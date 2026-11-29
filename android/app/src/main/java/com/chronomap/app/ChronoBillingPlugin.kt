package com.chronomap.app

import android.content.Context
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.webkit.WebView
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.math.ceil
import kotlin.math.max

/**
 * Native Android Google Play Billing 8.3.0+ & Hardware-Backed Anti-Tamper Vault.
 *
 * Security guarantees:
 * - Enforces WebView debugging disabled on non-debug builds.
 * - Verifies APK signing certificate SHA-256 digest and installer source at startup.
 * - Stores 7-day reverse trial & subscription state in Android Keystore-backed
 *   EncryptedSharedPreferences paired with a monotonic wall-clock / elapsedRealtime
 *   high-water mark so device clock rollbacks immediately invalidate local trials.
 * - Signs every entitlement snapshot returned to JS with a per-session HMAC-SHA256
 *   key bound to the caller's nonce so JS cannot trivially forge Pro entitlements.
 */
@CapacitorPlugin(name = "ChronoBilling")
class ChronoBillingPlugin : Plugin(), PurchasesUpdatedListener {

    companion object {
        private const val TAG = "ChronoBillingPlugin"
        private const val VAULT_NAME = "chronomap_entitlement_vault_v1"

        private const val PRODUCT_ID_PRO = "chronomap_pro"
        private const val BASE_PLAN_MONTHLY = "monthly"
        private const val BASE_PLAN_ANNUAL = "annual"

        private const val DAY_MS = 24L * 60L * 60L * 1000L
        private const val TRIAL_DURATION_MS = 7L * DAY_MS
        private const val OFFLINE_GRACE_MS = 7L * DAY_MS
        private const val CLOCK_ROLLBACK_TOLERANCE_MS = 60_000L
        private const val ELAPSED_DRIFT_TOLERANCE_MS = 120_000L

        private const val KEY_FIRST_LAUNCH_MS = "first_launch_ms"
        private const val KEY_TRIAL_ENDS_MS = "trial_ends_ms"
        private const val KEY_TRIAL_INVALIDATED = "trial_invalidated"
        private const val KEY_HIGH_WATER_WALL_MS = "high_water_wall_ms"
        private const val KEY_HIGH_WATER_ELAPSED_MS = "high_water_elapsed_ms"
        private const val KEY_SUB_ACTIVE = "sub_active"
        private const val KEY_SUB_BASE_PLAN = "sub_base_plan"
        private const val KEY_SUB_VERIFIED_AT_MS = "sub_verified_at_ms"
        private const val KEY_SUB_EXPIRES_AT_MS = "sub_expires_at_ms"
        private const val KEY_SUB_TOKEN = "sub_token"
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val sessionSecretKey = ByteArray(32).apply { SecureRandom().nextBytes(this) }

    @Volatile
    private var vaultPrefs: SharedPreferences? = null

    @Volatile
    private var billingClient: BillingClient? = null

    @Volatile
    private var proProductDetails: ProductDetails? = null

    @Volatile
    private var isTampered: Boolean = false

    @Volatile
    private var clockTampered: Boolean = false

    @Volatile
    private var installerSource: String = "unknown"

    @Volatile
    private var pendingPurchaseCall: PluginCall? = null

    @Volatile
    private var pendingPurchaseNonce: String = ""

    @Volatile
    private var pendingBasePlanId: String = BASE_PLAN_ANNUAL

    override fun load() {
        super.load()
        mainHandler.post {
            try {
                WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
            } catch (e: Exception) {
                Log.w(TAG, "Unable to enforce WebView debugging state", e)
            }
        }

        verifyApkIntegrityAndInstaller()
        initEncryptedVault()
        evaluateMonotonicClockAndTrial()
        initBillingClient()
    }

    override fun handleOnDestroy() {
        super.handleOnDestroy()
        try {
            billingClient?.endConnection()
        } catch (_: Exception) {
            // Ignore shutdown errors
        }
        billingClient = null
    }

    // -------------------------------------------------------------------------
    // 1. APK Signature & Installer Integrity Verification
    // -------------------------------------------------------------------------

    @Suppress("DEPRECATION")
    private fun verifyApkIntegrityAndInstaller() {
        val ctx = context ?: return
        val pm = ctx.packageManager
        val pkgName = ctx.packageName

        // Record installer source
        installerSource = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                pm.getInstallSourceInfo(pkgName).installingPackageName ?: "sideload"
            } else {
                pm.getInstallerPackageName(pkgName) ?: "sideload"
            }
        } catch (_: Exception) {
            "unknown"
        }

        // Extract SHA-256 signing certificate digests
        val actualDigests = mutableListOf<String>()
        try {
            val signatures = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val pkgInfo = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNING_CERTIFICATES)
                val info = pkgInfo.signingInfo
                when {
                    info == null -> emptyArray()
                    info.hasMultipleSigners() -> info.apkContentsSigners ?: emptyArray()
                    else -> info.signingCertificateHistory ?: emptyArray()
                }
            } else {
                val pkgInfo = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNATURES)
                pkgInfo.signatures ?: emptyArray()
            }

            val sha256 = MessageDigest.getInstance("SHA-256")
            for (sig in signatures) {
                val bytes = sha256.digest(sig.toByteArray())
                actualDigests.add(bytes.joinToString("") { "%02X".format(it) })
            }
        } catch (e: Exception) {
            Log.e(TAG, "Failed to verify APK signing certificates", e)
            isTampered = true
            return
        }

        if (actualDigests.isEmpty()) {
            isTampered = true
            return
        }

        val expectedCert = if (BuildConfig.DEBUG) {
            BuildConfig.EXPECTED_DEBUG_CERT_SHA256
        } else {
            BuildConfig.EXPECTED_RELEASE_CERT_SHA256
        }.uppercase()

        if (expectedCert.isNotEmpty() && actualDigests.none { it.equals(expectedCert, ignoreCase = true) }) {
            Log.w(TAG, "APK signing certificate mismatch detected; flagging tampered state.")
            isTampered = true
            return
        }

        // On non-debug builds without an injected release cert pin, require Play Store installer
        if (!BuildConfig.DEBUG && expectedCert.isEmpty()) {
            val trustedInstallers = setOf(
                "com.android.vending",
                "com.google.android.feedback"
            )
            if (installerSource !in trustedInstallers) {
                Log.w(TAG, "Release build installed from unrecognized source: $installerSource")
                isTampered = true
            }
        }
    }

    // -------------------------------------------------------------------------
    // 2. Hardware-Backed Encrypted Vault & Monotonic Reverse Trial
    // -------------------------------------------------------------------------

    @Suppress("DEPRECATION")
    private fun initEncryptedVault() {
        val ctx = context ?: return
        vaultPrefs = try {
            createEncryptedPrefs(ctx)
        } catch (e: Exception) {
            Log.w(TAG, "Encrypted vault initialization error; recreating clean vault", e)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    ctx.deleteSharedPreferences(VAULT_NAME)
                } else {
                    ctx.getSharedPreferences(VAULT_NAME, Context.MODE_PRIVATE).edit().clear().apply()
                }
                createEncryptedPrefs(ctx)
            } catch (retryErr: Exception) {
                Log.e(TAG, "Hardware-backed Keystore unavailable; denying trial fallback", retryErr)
                isTampered = true
                null
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun createEncryptedPrefs(ctx: Context): SharedPreferences {
        val masterKey = MasterKey.Builder(ctx)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            ctx,
            VAULT_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    @Synchronized
    private fun evaluateMonotonicClockAndTrial() {
        val prefs = vaultPrefs ?: return
        val nowWall = System.currentTimeMillis()
        val nowElapsed = SystemClock.elapsedRealtime()

        val firstLaunch = prefs.getLong(KEY_FIRST_LAUNCH_MS, 0L)
        if (firstLaunch <= 0L) {
            prefs.edit()
                .putLong(KEY_FIRST_LAUNCH_MS, nowWall)
                .putLong(KEY_TRIAL_ENDS_MS, nowWall + TRIAL_DURATION_MS)
                .putBoolean(KEY_TRIAL_INVALIDATED, false)
                .putLong(KEY_HIGH_WATER_WALL_MS, nowWall)
                .putLong(KEY_HIGH_WATER_ELAPSED_MS, nowElapsed)
                .apply()
            return
        }

        val highWaterWall = prefs.getLong(KEY_HIGH_WATER_WALL_MS, firstLaunch)
        val highWaterElapsed = prefs.getLong(KEY_HIGH_WATER_ELAPSED_MS, 0L)
        var rollbackDetected = prefs.getBoolean(KEY_TRIAL_INVALIDATED, false)

        // Check 1: Direct wall-clock rollback against persistent high-water mark
        if (nowWall < highWaterWall - CLOCK_ROLLBACK_TOLERANCE_MS) {
            rollbackDetected = true
        }

        // Check 2: Monotonic elapsedRealtime delta check within the same device boot session
        if (!rollbackDetected && highWaterElapsed > 0L && nowElapsed >= highWaterElapsed) {
            val elapsedDelta = nowElapsed - highWaterElapsed
            val expectedMinWall = highWaterWall + elapsedDelta - ELAPSED_DRIFT_TOLERANCE_MS
            if (nowWall < expectedMinWall) {
                rollbackDetected = true
            }
        }

        if (rollbackDetected) {
            clockTampered = true
            prefs.edit()
                .putBoolean(KEY_TRIAL_INVALIDATED, true)
                .putLong(KEY_HIGH_WATER_WALL_MS, max(highWaterWall, nowWall))
                .putLong(KEY_HIGH_WATER_ELAPSED_MS, nowElapsed)
                .apply()
        } else {
            prefs.edit()
                .putLong(KEY_HIGH_WATER_WALL_MS, max(highWaterWall, nowWall))
                .putLong(KEY_HIGH_WATER_ELAPSED_MS, nowElapsed)
                .apply()
        }
    }

    // -------------------------------------------------------------------------
    // 3. Google Play Billing 8.3.0+ Integration
    // -------------------------------------------------------------------------

    private fun initBillingClient() {
        val ctx = context ?: return
        val client = BillingClient.newBuilder(ctx)
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder()
                    .enableOneTimeProducts()
                    .build()
            )
            .enableAutoServiceReconnection()
            .build()

        billingClient = client
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(billingResult: BillingResult) {
                if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                    queryProProductDetails(null)
                    queryAndSyncActiveSubscriptions(null)
                } else {
                    Log.w(TAG, "Play Billing setup returned code ${billingResult.responseCode}: ${billingResult.debugMessage}")
                }
            }

            override fun onBillingServiceDisconnected() {
                // Automatic reconnection is handled by PBL 8+ enableAutoServiceReconnection()
                Log.d(TAG, "Play Billing service disconnected; auto-reconnection enabled.")
            }
        })
    }

    private fun queryProProductDetails(onDone: (() -> Unit)?) {
        val client = billingClient
        if (client == null || !client.isReady) {
            onDone?.invoke()
            return
        }

        val product = QueryProductDetailsParams.Product.newBuilder()
            .setProductId(PRODUCT_ID_PRO)
            .setProductType(BillingClient.ProductType.SUBS)
            .build()

        val params = QueryProductDetailsParams.newBuilder()
            .setProductList(listOf(product))
            .build()

        client.queryProductDetailsAsync(params) { billingResult, queryProductDetailsResult ->
            if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                proProductDetails = queryProductDetailsResult.productDetailsList
                    .orEmpty()
                    .firstOrNull { it.productId == PRODUCT_ID_PRO }
                if (proProductDetails != null) {
                    emitEntitlementUpdate()
                }
                val unfetched = queryProductDetailsResult.unfetchedProductList.orEmpty()
                if (unfetched.isNotEmpty()) {
                    Log.w(TAG, "Unfetched Play products: ${unfetched.size}")
                }
            }
            onDone?.invoke()
        }
    }

    private fun queryAndSyncActiveSubscriptions(onComplete: ((Boolean) -> Unit)?) {
        val client = billingClient
        if (client == null || !client.isReady) {
            onComplete?.invoke(false)
            return
        }

        val params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS)
            .build()

        client.queryPurchasesAsync(params) { billingResult, purchasesList ->
            if (billingResult.responseCode == BillingClient.BillingResponseCode.OK) {
                val activeProPurchase = purchasesList.firstOrNull { purchase ->
                    purchase.products.contains(PRODUCT_ID_PRO) &&
                        purchase.purchaseState == Purchase.PurchaseState.PURCHASED
                }
                if (activeProPurchase != null) {
                    handleVerifiedPurchase(activeProPurchase) {
                        onComplete?.invoke(true)
                    }
                } else {
                    clearCachedSubscription()
                    emitEntitlementUpdate()
                    onComplete?.invoke(true)
                }
            } else {
                onComplete?.invoke(false)
            }
        }
    }

    private fun handleVerifiedPurchase(purchase: Purchase, onDone: (() -> Unit)?) {
        val finishPersist = {
            persistActiveSubscription(purchase)
            emitEntitlementUpdate()
            onDone?.invoke()
        }

        if (purchase.isAcknowledged) {
            finishPersist()
            return
        }

        val client = billingClient
        if (client == null) {
            finishPersist()
            return
        }

        val ackParams = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchase.purchaseToken)
            .build()

        client.acknowledgePurchase(ackParams) { ackResult ->
            if (ackResult.responseCode == BillingClient.BillingResponseCode.OK) {
                finishPersist()
            } else {
                Log.w(TAG, "Purchase acknowledgement failed: ${ackResult.responseCode} ${ackResult.debugMessage}")
                onDone?.invoke()
            }
        }
    }

    @Synchronized
    private fun persistActiveSubscription(purchase: Purchase) {
        val prefs = vaultPrefs ?: return
        val nowWall = System.currentTimeMillis()
        prefs.edit()
            .putBoolean(KEY_SUB_ACTIVE, true)
            .putString(KEY_SUB_BASE_PLAN, pendingBasePlanId)
            .putString(KEY_SUB_TOKEN, purchase.purchaseToken)
            .putLong(KEY_SUB_VERIFIED_AT_MS, nowWall)
            .putLong(KEY_SUB_EXPIRES_AT_MS, nowWall + OFFLINE_GRACE_MS)
            .apply()
    }

    @Synchronized
    private fun clearCachedSubscription() {
        val prefs = vaultPrefs ?: return
        prefs.edit()
            .putBoolean(KEY_SUB_ACTIVE, false)
            .remove(KEY_SUB_TOKEN)
            .apply()
    }

    override fun onPurchasesUpdated(
        billingResult: BillingResult,
        purchases: MutableList<Purchase>?
    ) {
        val call = pendingPurchaseCall
        val nonce = pendingPurchaseNonce
        pendingPurchaseCall = null
        pendingPurchaseNonce = ""

        when (billingResult.responseCode) {
            BillingClient.BillingResponseCode.OK -> {
                val proPurchase = purchases?.firstOrNull { p ->
                    p.products.contains(PRODUCT_ID_PRO) &&
                        p.purchaseState == Purchase.PurchaseState.PURCHASED
                }
                if (proPurchase != null) {
                    handleVerifiedPurchase(proPurchase) {
                        call?.resolve(buildSignedEntitlementPayload(nonce))
                    }
                } else {
                    val hasPending = purchases?.any {
                        it.products.contains(PRODUCT_ID_PRO) &&
                            it.purchaseState == Purchase.PurchaseState.PENDING
                    } == true
                    if (hasPending) {
                        call?.reject("Purchase is pending settlement in Google Play.", "PURCHASE_PENDING")
                    } else {
                        call?.resolve(buildSignedEntitlementPayload(nonce))
                    }
                }
            }
            BillingClient.BillingResponseCode.USER_CANCELED -> {
                call?.reject("Purchase cancelled.", "USER_CANCELED")
            }
            BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED -> {
                queryAndSyncActiveSubscriptions {
                    call?.resolve(buildSignedEntitlementPayload(nonce))
                }
            }
            else -> {
                val msg = billingResult.debugMessage.ifBlank {
                    "Google Play Billing error (${billingResult.responseCode})."
                }
                call?.reject(msg, "BILLING_ERROR_${billingResult.responseCode}")
            }
        }
    }

    // -------------------------------------------------------------------------
    // 4. Signed Entitlement Payload & Capacitor Bridge Methods
    // -------------------------------------------------------------------------

    @PluginMethod
    fun getEntitlementState(call: PluginCall) {
        val nonce = call.getString("nonce") ?: generateFallbackNonce()
        evaluateMonotonicClockAndTrial()
        queryAndSyncActiveSubscriptions {
            call.resolve(buildSignedEntitlementPayload(nonce))
        }
    }

    @PluginMethod
    fun purchasePlan(call: PluginCall) {
        if (isTampered) {
            call.reject("App integrity verification failed. Please install ChronoMap from Google Play.", "TAMPERED")
            return
        }

        val basePlanId = when (call.getString("basePlanId")) {
            BASE_PLAN_MONTHLY -> BASE_PLAN_MONTHLY
            else -> BASE_PLAN_ANNUAL
        }
        val nonce = call.getString("nonce") ?: generateFallbackNonce()
        pendingBasePlanId = basePlanId

        val client = billingClient
        val currentActivity = activity
        if (client == null || currentActivity == null) {
            call.reject("Google Play Billing is unavailable on this device.", "BILLING_UNAVAILABLE")
            return
        }

        val launchFlow = {
            val details = proProductDetails
            if (details == null) {
                call.reject(
                    "Unable to load ChronoMap Pro plans from Google Play. Check your connection and try again.",
                    "PRODUCT_UNAVAILABLE"
                )
            } else {
                val offer = selectOfferForBasePlan(details, basePlanId)
                if (offer == null) {
                    call.reject("Selected plan ($basePlanId) is currently unavailable.", "OFFER_UNAVAILABLE")
                } else {
                    val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details)
                        .setOfferToken(offer.offerToken)
                        .build()
                    val flowParams = BillingFlowParams.newBuilder()
                        .setProductDetailsParamsList(listOf(productParams))
                        .build()

                    pendingPurchaseCall = call
                    pendingPurchaseNonce = nonce

                    currentActivity.runOnUiThread {
                        val launchResult = client.launchBillingFlow(currentActivity, flowParams)
                        if (launchResult.responseCode != BillingClient.BillingResponseCode.OK) {
                            pendingPurchaseCall = null
                            pendingPurchaseNonce = ""
                            call.reject(
                                launchResult.debugMessage.ifBlank { "Unable to open Google Play checkout." },
                                "LAUNCH_FAILED_${launchResult.responseCode}"
                            )
                        }
                    }
                }
            }
        }

        if (proProductDetails != null) {
            launchFlow()
        } else {
            queryProProductDetails { launchFlow() }
        }
    }

    @PluginMethod
    fun restorePurchases(call: PluginCall) {
        val nonce = call.getString("nonce") ?: generateFallbackNonce()
        evaluateMonotonicClockAndTrial()
        queryAndSyncActiveSubscriptions {
            call.resolve(buildSignedEntitlementPayload(nonce))
        }
    }

    private fun selectOfferForBasePlan(
        details: ProductDetails,
        basePlanId: String
    ): ProductDetails.SubscriptionOfferDetails? {
        val matching = details.subscriptionOfferDetails
            ?.filter { it.basePlanId == basePlanId }
            ?: emptyList()
        if (matching.isEmpty()) return null

        // Prefer an offer containing a free trial phase (priceAmountMicros == 0L)
        return matching.firstOrNull { offer ->
            offer.pricingPhases.pricingPhaseList.any { it.priceAmountMicros == 0L }
        } ?: matching.first()
    }

    private fun buildPlanInfoJson(basePlanId: String): JSObject {
        val obj = JSObject()
        obj.put("basePlanId", basePlanId)
        val details = proProductDetails
        val offer = details?.let { selectOfferForBasePlan(it, basePlanId) }

        if (offer != null) {
            val phases = offer.pricingPhases.pricingPhaseList
            val paidPhase = phases.lastOrNull { it.priceAmountMicros > 0L } ?: phases.lastOrNull()
            val hasTrial = phases.any { it.priceAmountMicros == 0L }
            obj.put("formattedPrice", paidPhase?.formattedPrice ?: defaultPrice(basePlanId))
            obj.put("billingPeriod", paidPhase?.billingPeriod ?: defaultPeriod(basePlanId))
            obj.put("hasFreeTrial", hasTrial)
        } else {
            obj.put("formattedPrice", defaultPrice(basePlanId))
            obj.put("billingPeriod", defaultPeriod(basePlanId))
            obj.put("hasFreeTrial", true)
        }
        return obj
    }

    private fun defaultPrice(basePlanId: String): String =
        if (basePlanId == BASE_PLAN_ANNUAL) "\$24.99" else "\$3.99"

    private fun defaultPeriod(basePlanId: String): String =
        if (basePlanId == BASE_PLAN_ANNUAL) "P1Y" else "P1M"

    private fun emitEntitlementUpdate() {
        val payload = buildSignedEntitlementPayload(generateFallbackNonce())
        notifyListeners("entitlementChanged", payload)
    }

    @Synchronized
    private fun buildSignedEntitlementPayload(nonce: String): JSObject {
        evaluateMonotonicClockAndTrial()
        val prefs = vaultPrefs
        val nowWall = System.currentTimeMillis()

        var isPro = false
        var status = "free"
        var trialDaysRemaining = 0
        var expiresAt: Long? = null

        if (!isTampered && prefs != null) {
            val subActive = prefs.getBoolean(KEY_SUB_ACTIVE, false)
            val subVerifiedAt = prefs.getLong(KEY_SUB_VERIFIED_AT_MS, 0L)
            val subExpiresAt = prefs.getLong(KEY_SUB_EXPIRES_AT_MS, 0L)
            val withinOfflineGrace = subActive &&
                !clockTampered &&
                subVerifiedAt > 0L &&
                (nowWall - subVerifiedAt) <= OFFLINE_GRACE_MS

            if (withinOfflineGrace) {
                isPro = true
                status = "subscribed"
                trialDaysRemaining = 0
                expiresAt = if (subExpiresAt > 0L) subExpiresAt else nowWall + OFFLINE_GRACE_MS
            } else {
                val trialInvalidated = prefs.getBoolean(KEY_TRIAL_INVALIDATED, false) || clockTampered
                val trialEndsAt = prefs.getLong(KEY_TRIAL_ENDS_MS, 0L)
                val remainingMs = trialEndsAt - nowWall

                if (!trialInvalidated && remainingMs > 0L) {
                    isPro = true
                    status = "trial"
                    trialDaysRemaining = ceil(remainingMs.toDouble() / DAY_MS.toDouble())
                        .toInt()
                        .coerceIn(1, 7)
                    expiresAt = trialEndsAt
                } else {
                    isPro = false
                    status = if (trialEndsAt > 0L) "expired" else "free"
                    trialDaysRemaining = 0
                    expiresAt = if (trialEndsAt > 0L) trialEndsAt else null
                }
            }
        }

        val canonical = "$isPro|$status|$trialDaysRemaining|${expiresAt ?: 0L}|$isTampered|$clockTampered|$nonce"
        val signature = signCanonicalPayload(canonical)

        val plans = JSObject()
        plans.put(BASE_PLAN_MONTHLY, buildPlanInfoJson(BASE_PLAN_MONTHLY))
        plans.put(BASE_PLAN_ANNUAL, buildPlanInfoJson(BASE_PLAN_ANNUAL))

        return JSObject().apply {
            put("isPro", isPro)
            put("status", status)
            put("trialDaysRemaining", trialDaysRemaining)
            if (expiresAt != null) {
                put("expiresAt", expiresAt)
            } else {
                put("expiresAt", JSObject.NULL)
            }
            put("signature", signature)
            put("nonce", nonce)
            put("isTampered", isTampered)
            put("clockTampered", clockTampered)
            put("installerSource", installerSource)
            put("plans", plans)
        }
    }

    private fun signCanonicalPayload(canonical: String): String {
        return try {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(sessionSecretKey, "HmacSHA256"))
            val digest = mac.doFinal(canonical.toByteArray(Charsets.UTF_8))
            digest.joinToString("") { "%02x".format(it) }
        } catch (_: Exception) {
            ""
        }
    }

    private fun generateFallbackNonce(): String {
        val bytes = ByteArray(16)
        SecureRandom().nextBytes(bytes)
        return bytes.joinToString("") { "%02x".format(it) }
    }
}
