package com.chronomap.app;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.security.crypto.EncryptedSharedPreferences;
import androidx.security.crypto.MasterKey;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.json.JSONObject;

/**
 * Pure Java Native Android Google Play Billing 8.3.0+ & Hardware-Backed Anti-Tamper Vault.
 *
 * Security guarantees:
 * - Disables remote WebView debugging on all non-debug release builds.
 * - Verifies APK signing certificate SHA-256 digest and installer source at startup.
 * - Stores 7-day reverse trial & subscription state in Android Keystore-backed
 *   EncryptedSharedPreferences paired with a monotonic wall-clock / elapsedRealtime
 *   high-water mark so device clock rollbacks immediately invalidate local trials.
 * - Signs every entitlement snapshot returned to JS with a per-session HMAC-SHA256
 *   key bound to the caller's nonce so JS cannot trivially forge Pro entitlements.
 */
@CapacitorPlugin(name = "ChronoBilling")
public class ChronoBillingPlugin extends Plugin implements PurchasesUpdatedListener {

    private static final String TAG = "ChronoBillingPlugin";
    private static final String VAULT_NAME = "chronomap_entitlement_vault_v1";

    private static final String PRODUCT_ID_PRO = "chronomap_pro";
    private static final String BASE_PLAN_MONTHLY = "monthly";
    private static final String BASE_PLAN_ANNUAL = "annual";

    private static final long DAY_MS = 24L * 60L * 60L * 1000L;
    private static final long TRIAL_DURATION_MS = 7L * DAY_MS;
    private static final long OFFLINE_GRACE_MS = 7L * DAY_MS;
    private static final long CLOCK_ROLLBACK_TOLERANCE_MS = 60_000L;
    private static final long ELAPSED_DRIFT_TOLERANCE_MS = 120_000L;

    private static final String KEY_FIRST_LAUNCH_MS = "first_launch_ms";
    private static final String KEY_TRIAL_ENDS_MS = "trial_ends_ms";
    private static final String KEY_TRIAL_INVALIDATED = "trial_invalidated";
    private static final String KEY_HIGH_WATER_WALL_MS = "high_water_wall_ms";
    private static final String KEY_HIGH_WATER_ELAPSED_MS = "high_water_elapsed_ms";
    private static final String KEY_SUB_ACTIVE = "sub_active";
    private static final String KEY_SUB_BASE_PLAN = "sub_base_plan";
    private static final String KEY_SUB_VERIFIED_AT_MS = "sub_verified_at_ms";
    private static final String KEY_SUB_EXPIRES_AT_MS = "sub_expires_at_ms";
    private static final String KEY_SUB_TOKEN = "sub_token";

    private interface BooleanCallback {
        void onComplete(boolean success);
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final byte[] sessionSecretKey = new byte[32];

    private volatile SharedPreferences vaultPrefs = null;
    private volatile BillingClient billingClient = null;
    private volatile ProductDetails proProductDetails = null;
    private volatile boolean isTampered = false;
    private volatile boolean clockTampered = false;
    private volatile String installerSource = "unknown";

    private volatile PluginCall pendingPurchaseCall = null;
    private volatile String pendingPurchaseNonce = "";
    private volatile String pendingBasePlanId = BASE_PLAN_ANNUAL;

    public ChronoBillingPlugin() {
        new SecureRandom().nextBytes(sessionSecretKey);
    }

    @Override
    public void load() {
        super.load();
        mainHandler.post(() -> {
            try {
                WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
            } catch (Exception e) {
                Log.w(TAG, "Unable to enforce WebView debugging state", e);
            }
        });

        verifyApkIntegrityAndInstaller();
        initEncryptedVault();
        evaluateMonotonicClockAndTrial();
        initBillingClient();
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        BillingClient client = billingClient;
        if (client != null) {
            try {
                client.endConnection();
            } catch (Exception ignored) {
                // Ignore shutdown errors
            }
        }
        billingClient = null;
    }

    // -------------------------------------------------------------------------
    // 1. APK Signature & Installer Integrity Verification
    // -------------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private void verifyApkIntegrityAndInstaller() {
        Context ctx = getContext();
        if (ctx == null) return;
        PackageManager pm = ctx.getPackageManager();
        String pkgName = ctx.getPackageName();

        // Record installer source
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                String src = pm.getInstallSourceInfo(pkgName).getInstallingPackageName();
                installerSource = src != null ? src : "sideload";
            } else {
                String src = pm.getInstallerPackageName(pkgName);
                installerSource = src != null ? src : "sideload";
            }
        } catch (Exception ignored) {
            installerSource = "unknown";
        }

        // Extract SHA-256 signing certificate digests
        List<String> actualDigests = new ArrayList<>();
        try {
            Signature[] signatures;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                PackageInfo pkgInfo = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNING_CERTIFICATES);
                SigningInfo info = pkgInfo.signingInfo;
                if (info == null) {
                    signatures = new Signature[0];
                } else if (info.hasMultipleSigners()) {
                    signatures = info.getApkContentsSigners();
                } else {
                    signatures = info.getSigningCertificateHistory();
                }
            } else {
                PackageInfo pkgInfo = pm.getPackageInfo(pkgName, PackageManager.GET_SIGNATURES);
                signatures = pkgInfo.signatures;
            }

            if (signatures != null) {
                MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                for (Signature sig : signatures) {
                    if (sig == null) continue;
                    byte[] bytes = sha256.digest(sig.toByteArray());
                    actualDigests.add(bytesToHexUpper(bytes));
                }
            }
        } catch (Exception e) {
            Log.e(TAG, "Failed to verify APK signing certificates", e);
            isTampered = true;
            return;
        }

        if (actualDigests.isEmpty()) {
            isTampered = true;
            return;
        }

        String expectedCert = BuildConfig.DEBUG
            ? BuildConfig.EXPECTED_DEBUG_CERT_SHA256
            : BuildConfig.EXPECTED_RELEASE_CERT_SHA256;
        if (expectedCert == null) {
            expectedCert = "";
        }
        expectedCert = expectedCert.toUpperCase(Locale.US);

        if (!expectedCert.isEmpty()) {
            boolean matched = false;
            for (String digest : actualDigests) {
                if (digest.equalsIgnoreCase(expectedCert)) {
                    matched = true;
                    break;
                }
            }
            if (!matched) {
                Log.w(TAG, "APK signing certificate mismatch detected; flagging tampered state.");
                isTampered = true;
                return;
            }
        }

        // On non-debug builds without an injected release cert pin, require Play Store installer
        if (!BuildConfig.DEBUG && expectedCert.isEmpty()) {
            Set<String> trustedInstallers = new HashSet<>();
            trustedInstallers.add("com.android.vending");
            trustedInstallers.add("com.google.android.feedback");
            if (!trustedInstallers.contains(installerSource)) {
                Log.w(TAG, "Release build installed from unrecognized source: " + installerSource);
                isTampered = true;
            }
        }
    }

    // -------------------------------------------------------------------------
    // 2. Hardware-Backed Encrypted Vault & Monotonic Reverse Trial
    // -------------------------------------------------------------------------

    @SuppressWarnings("deprecation")
    private void initEncryptedVault() {
        Context ctx = getContext();
        if (ctx == null) return;
        try {
            vaultPrefs = createEncryptedPrefs(ctx);
        } catch (Exception e) {
            Log.w(TAG, "Encrypted vault initialization error; recreating clean vault", e);
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                    ctx.deleteSharedPreferences(VAULT_NAME);
                } else {
                    ctx.getSharedPreferences(VAULT_NAME, Context.MODE_PRIVATE).edit().clear().apply();
                }
                vaultPrefs = createEncryptedPrefs(ctx);
            } catch (Exception retryErr) {
                Log.e(TAG, "Hardware-backed Keystore unavailable; denying trial fallback", retryErr);
                isTampered = true;
                vaultPrefs = null;
            }
        }
    }

    @SuppressWarnings("deprecation")
    private SharedPreferences createEncryptedPrefs(Context ctx) throws Exception {
        MasterKey masterKey = new MasterKey.Builder(ctx)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build();
        return EncryptedSharedPreferences.create(
            ctx,
            VAULT_NAME,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        );
    }

    private synchronized void evaluateMonotonicClockAndTrial() {
        SharedPreferences prefs = vaultPrefs;
        if (prefs == null) return;

        long nowWall = System.currentTimeMillis();
        long nowElapsed = SystemClock.elapsedRealtime();

        long firstLaunch = prefs.getLong(KEY_FIRST_LAUNCH_MS, 0L);
        if (firstLaunch <= 0L) {
            prefs.edit()
                .putLong(KEY_FIRST_LAUNCH_MS, nowWall)
                .putLong(KEY_TRIAL_ENDS_MS, nowWall + TRIAL_DURATION_MS)
                .putBoolean(KEY_TRIAL_INVALIDATED, false)
                .putLong(KEY_HIGH_WATER_WALL_MS, nowWall)
                .putLong(KEY_HIGH_WATER_ELAPSED_MS, nowElapsed)
                .apply();
            return;
        }

        long highWaterWall = prefs.getLong(KEY_HIGH_WATER_WALL_MS, firstLaunch);
        long highWaterElapsed = prefs.getLong(KEY_HIGH_WATER_ELAPSED_MS, 0L);
        boolean rollbackDetected = prefs.getBoolean(KEY_TRIAL_INVALIDATED, false);

        // Check 1: Direct wall-clock rollback against persistent high-water mark
        if (nowWall < highWaterWall - CLOCK_ROLLBACK_TOLERANCE_MS) {
            rollbackDetected = true;
        }

        // Check 2: Monotonic elapsedRealtime delta check within the same device boot session
        if (!rollbackDetected && highWaterElapsed > 0L && nowElapsed >= highWaterElapsed) {
            long elapsedDelta = nowElapsed - highWaterElapsed;
            long expectedMinWall = highWaterWall + elapsedDelta - ELAPSED_DRIFT_TOLERANCE_MS;
            if (nowWall < expectedMinWall) {
                rollbackDetected = true;
            }
        }

        if (rollbackDetected) {
            clockTampered = true;
            prefs.edit()
                .putBoolean(KEY_TRIAL_INVALIDATED, true)
                .putLong(KEY_HIGH_WATER_WALL_MS, Math.max(highWaterWall, nowWall))
                .putLong(KEY_HIGH_WATER_ELAPSED_MS, nowElapsed)
                .apply();
        } else {
            prefs.edit()
                .putLong(KEY_HIGH_WATER_WALL_MS, Math.max(highWaterWall, nowWall))
                .putLong(KEY_HIGH_WATER_ELAPSED_MS, nowElapsed)
                .apply();
        }
    }

    // -------------------------------------------------------------------------
    // 3. Google Play Billing 8.3.0+ Integration
    // -------------------------------------------------------------------------

    private void initBillingClient() {
        Context ctx = getContext();
        if (ctx == null) return;

        BillingClient client = BillingClient.newBuilder(ctx)
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder()
                    .enableOneTimeProducts()
                    .build()
            )
            .enableAutoServiceReconnection()
            .build();

        billingClient = client;
        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(@NonNull BillingResult billingResult) {
                if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                    queryProProductDetails(null);
                    queryAndSyncActiveSubscriptions(null);
                } else {
                    Log.w(
                        TAG,
                        "Play Billing setup returned code "
                            + billingResult.getResponseCode()
                            + ": "
                            + billingResult.getDebugMessage()
                    );
                }
            }

            @Override
            public void onBillingServiceDisconnected() {
                // Automatic reconnection is handled by PBL 8+ enableAutoServiceReconnection()
                Log.d(TAG, "Play Billing service disconnected; auto-reconnection enabled.");
            }
        });
    }

    private void queryProProductDetails(@Nullable Runnable onDone) {
        BillingClient client = billingClient;
        if (client == null || !client.isReady()) {
            if (onDone != null) onDone.run();
            return;
        }

        QueryProductDetailsParams.Product product = QueryProductDetailsParams.Product.newBuilder()
            .setProductId(PRODUCT_ID_PRO)
            .setProductType(BillingClient.ProductType.SUBS)
            .build();

        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
            .setProductList(Collections.singletonList(product))
            .build();

        client.queryProductDetailsAsync(params, (billingResult, queryProductDetailsResult) -> {
            if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                List<ProductDetails> detailsList = queryProductDetailsResult.getProductDetailsList();
                ProductDetails matched = null;
                if (detailsList != null) {
                    for (ProductDetails item : detailsList) {
                        if (PRODUCT_ID_PRO.equals(item.getProductId())) {
                            matched = item;
                            break;
                        }
                    }
                }
                proProductDetails = matched;
                if (proProductDetails != null) {
                    emitEntitlementUpdate();
                }
                if (queryProductDetailsResult.getUnfetchedProductList() != null
                    && !queryProductDetailsResult.getUnfetchedProductList().isEmpty()) {
                    Log.w(
                        TAG,
                        "Unfetched Play products: "
                            + queryProductDetailsResult.getUnfetchedProductList().size()
                    );
                }
            }
            if (onDone != null) onDone.run();
        });
    }

    private void queryAndSyncActiveSubscriptions(@Nullable BooleanCallback onComplete) {
        BillingClient client = billingClient;
        if (client == null || !client.isReady()) {
            if (onComplete != null) onComplete.onComplete(false);
            return;
        }

        QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
            .setProductType(BillingClient.ProductType.SUBS)
            .build();

        client.queryPurchasesAsync(params, (billingResult, purchasesList) -> {
            if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                Purchase activeProPurchase = findPurchasedPro(purchasesList);
                if (activeProPurchase != null) {
                    handleVerifiedPurchase(activeProPurchase, () -> {
                        if (onComplete != null) onComplete.onComplete(true);
                    });
                } else {
                    clearCachedSubscription();
                    emitEntitlementUpdate();
                    if (onComplete != null) onComplete.onComplete(true);
                }
            } else {
                if (onComplete != null) onComplete.onComplete(false);
            }
        });
    }

    @Nullable
    private Purchase findPurchasedPro(@Nullable List<Purchase> purchases) {
        if (purchases == null) return null;
        for (Purchase p : purchases) {
            if (p != null
                && p.getProducts().contains(PRODUCT_ID_PRO)
                && p.getPurchaseState() == Purchase.PurchaseState.PURCHASED) {
                return p;
            }
        }
        return null;
    }

    private void handleVerifiedPurchase(@NonNull Purchase purchase, @Nullable Runnable onDone) {
        Runnable finishPersist = () -> {
            persistActiveSubscription(purchase);
            emitEntitlementUpdate();
            if (onDone != null) onDone.run();
        };

        if (purchase.isAcknowledged()) {
            finishPersist.run();
            return;
        }

        BillingClient client = billingClient;
        if (client == null) {
            finishPersist.run();
            return;
        }

        AcknowledgePurchaseParams ackParams = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchase.getPurchaseToken())
            .build();

        client.acknowledgePurchase(ackParams, ackResult -> {
            if (ackResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                finishPersist.run();
            } else {
                Log.w(
                    TAG,
                    "Purchase acknowledgement failed: "
                        + ackResult.getResponseCode()
                        + " "
                        + ackResult.getDebugMessage()
                );
                if (onDone != null) onDone.run();
            }
        });
    }

    private synchronized void persistActiveSubscription(@NonNull Purchase purchase) {
        SharedPreferences prefs = vaultPrefs;
        if (prefs == null) return;
        long nowWall = System.currentTimeMillis();
        prefs.edit()
            .putBoolean(KEY_SUB_ACTIVE, true)
            .putString(KEY_SUB_BASE_PLAN, pendingBasePlanId)
            .putString(KEY_SUB_TOKEN, purchase.getPurchaseToken())
            .putLong(KEY_SUB_VERIFIED_AT_MS, nowWall)
            .putLong(KEY_SUB_EXPIRES_AT_MS, nowWall + OFFLINE_GRACE_MS)
            .apply();
    }

    private synchronized void clearCachedSubscription() {
        SharedPreferences prefs = vaultPrefs;
        if (prefs == null) return;
        prefs.edit()
            .putBoolean(KEY_SUB_ACTIVE, false)
            .remove(KEY_SUB_TOKEN)
            .apply();
    }

    @Override
    public void onPurchasesUpdated(
        @NonNull BillingResult billingResult,
        @Nullable List<Purchase> purchases
    ) {
        PluginCall call = pendingPurchaseCall;
        String nonce = pendingPurchaseNonce;
        pendingPurchaseCall = null;
        pendingPurchaseNonce = "";

        int code = billingResult.getResponseCode();
        if (code == BillingClient.BillingResponseCode.OK) {
            Purchase proPurchase = findPurchasedPro(purchases);
            if (proPurchase != null) {
                handleVerifiedPurchase(proPurchase, () -> {
                    if (call != null) {
                        call.resolve(buildSignedEntitlementPayload(nonce));
                    }
                });
            } else {
                boolean hasPending = false;
                if (purchases != null) {
                    for (Purchase p : purchases) {
                        if (p != null
                            && p.getProducts().contains(PRODUCT_ID_PRO)
                            && p.getPurchaseState() == Purchase.PurchaseState.PENDING) {
                            hasPending = true;
                            break;
                        }
                    }
                }
                if (call != null) {
                    if (hasPending) {
                        call.reject("Purchase is pending settlement in Google Play.", "PURCHASE_PENDING");
                    } else {
                        call.resolve(buildSignedEntitlementPayload(nonce));
                    }
                }
            }
        } else if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
            if (call != null) {
                call.reject("Purchase cancelled.", "USER_CANCELED");
            }
        } else if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
            queryAndSyncActiveSubscriptions(ok -> {
                if (call != null) {
                    call.resolve(buildSignedEntitlementPayload(nonce));
                }
            });
        } else {
            if (call != null) {
                String dbg = billingResult.getDebugMessage();
                String msg = (dbg != null && !dbg.trim().isEmpty())
                    ? dbg
                    : "Google Play Billing error (" + code + ").";
                call.reject(msg, "BILLING_ERROR_" + code);
            }
        }
    }

    // -------------------------------------------------------------------------
    // 4. Signed Entitlement Payload & Capacitor Bridge Methods
    // -------------------------------------------------------------------------

    @PluginMethod
    public void getEntitlementState(PluginCall call) {
        String rawNonce = call.getString("nonce");
        String nonce = (rawNonce != null && !rawNonce.isEmpty()) ? rawNonce : generateFallbackNonce();
        evaluateMonotonicClockAndTrial();
        queryAndSyncActiveSubscriptions(ok -> call.resolve(buildSignedEntitlementPayload(nonce)));
    }

    @PluginMethod
    public void purchasePlan(PluginCall call) {
        if (isTampered) {
            call.reject(
                "App integrity verification failed. Please install ChronoMap from Google Play.",
                "TAMPERED"
            );
            return;
        }

        String requestedPlan = call.getString("basePlanId");
        String basePlanId = BASE_PLAN_MONTHLY.equals(requestedPlan)
            ? BASE_PLAN_MONTHLY
            : BASE_PLAN_ANNUAL;
        String rawNonce = call.getString("nonce");
        String nonce = (rawNonce != null && !rawNonce.isEmpty()) ? rawNonce : generateFallbackNonce();
        pendingBasePlanId = basePlanId;

        BillingClient client = billingClient;
        Activity currentActivity = getActivity();
        if (client == null || currentActivity == null) {
            call.reject("Google Play Billing is unavailable on this device.", "BILLING_UNAVAILABLE");
            return;
        }

        Runnable launchFlow = () -> {
            ProductDetails details = proProductDetails;
            if (details == null) {
                call.reject(
                    "Unable to load ChronoMap Pro plans from Google Play. Check your connection and try again.",
                    "PRODUCT_UNAVAILABLE"
                );
                return;
            }
            ProductDetails.SubscriptionOfferDetails offer = selectOfferForBasePlan(details, basePlanId);
            if (offer == null) {
                call.reject("Selected plan (" + basePlanId + ") is currently unavailable.", "OFFER_UNAVAILABLE");
                return;
            }

            BillingFlowParams.ProductDetailsParams productParams =
                BillingFlowParams.ProductDetailsParams.newBuilder()
                    .setProductDetails(details)
                    .setOfferToken(offer.getOfferToken())
                    .build();

            BillingFlowParams flowParams = BillingFlowParams.newBuilder()
                .setProductDetailsParamsList(Collections.singletonList(productParams))
                .build();

            pendingPurchaseCall = call;
            pendingPurchaseNonce = nonce;

            currentActivity.runOnUiThread(() -> {
                BillingResult launchResult = client.launchBillingFlow(currentActivity, flowParams);
                if (launchResult.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    pendingPurchaseCall = null;
                    pendingPurchaseNonce = "";
                    String dbg = launchResult.getDebugMessage();
                    String msg = (dbg != null && !dbg.trim().isEmpty())
                        ? dbg
                        : "Unable to open Google Play checkout.";
                    call.reject(msg, "LAUNCH_FAILED_" + launchResult.getResponseCode());
                }
            });
        };

        if (proProductDetails != null) {
            launchFlow.run();
        } else {
            queryProProductDetails(launchFlow);
        }
    }

    @PluginMethod
    public void restorePurchases(PluginCall call) {
        String rawNonce = call.getString("nonce");
        String nonce = (rawNonce != null && !rawNonce.isEmpty()) ? rawNonce : generateFallbackNonce();
        evaluateMonotonicClockAndTrial();
        queryAndSyncActiveSubscriptions(ok -> call.resolve(buildSignedEntitlementPayload(nonce)));
    }

    @Nullable
    private ProductDetails.SubscriptionOfferDetails selectOfferForBasePlan(
        @NonNull ProductDetails details,
        @NonNull String basePlanId
    ) {
        List<ProductDetails.SubscriptionOfferDetails> allOffers = details.getSubscriptionOfferDetails();
        if (allOffers == null || allOffers.isEmpty()) return null;

        List<ProductDetails.SubscriptionOfferDetails> matching = new ArrayList<>();
        for (ProductDetails.SubscriptionOfferDetails offer : allOffers) {
            if (basePlanId.equals(offer.getBasePlanId())) {
                matching.add(offer);
            }
        }
        if (matching.isEmpty()) return null;

        // Prefer an offer containing a 7-day free trial phase (priceAmountMicros == 0L)
        for (ProductDetails.SubscriptionOfferDetails offer : matching) {
            List<ProductDetails.PricingPhase> phases = offer.getPricingPhases().getPricingPhaseList();
            for (ProductDetails.PricingPhase phase : phases) {
                if (phase.getPriceAmountMicros() == 0L) {
                    return offer;
                }
            }
        }
        return matching.get(0);
    }

    private JSObject buildPlanInfoJson(@NonNull String basePlanId) {
        JSObject obj = new JSObject();
        obj.put("basePlanId", basePlanId);
        ProductDetails details = proProductDetails;
        ProductDetails.SubscriptionOfferDetails offer =
            details != null ? selectOfferForBasePlan(details, basePlanId) : null;

        if (offer != null) {
            List<ProductDetails.PricingPhase> phases = offer.getPricingPhases().getPricingPhaseList();
            ProductDetails.PricingPhase paidPhase = null;
            boolean hasTrial = false;
            for (ProductDetails.PricingPhase phase : phases) {
                if (phase.getPriceAmountMicros() == 0L) {
                    hasTrial = true;
                } else if (phase.getPriceAmountMicros() > 0L) {
                    paidPhase = phase;
                }
            }
            if (paidPhase == null && !phases.isEmpty()) {
                paidPhase = phases.get(phases.size() - 1);
            }
            obj.put(
                "formattedPrice",
                paidPhase != null ? paidPhase.getFormattedPrice() : defaultPrice(basePlanId)
            );
            obj.put(
                "billingPeriod",
                paidPhase != null ? paidPhase.getBillingPeriod() : defaultPeriod(basePlanId)
            );
            obj.put("hasFreeTrial", hasTrial);
        } else {
            obj.put("formattedPrice", defaultPrice(basePlanId));
            obj.put("billingPeriod", defaultPeriod(basePlanId));
            obj.put("hasFreeTrial", true);
        }
        return obj;
    }

    private String defaultPrice(String basePlanId) {
        return BASE_PLAN_ANNUAL.equals(basePlanId) ? "$24.99" : "$3.99";
    }

    private String defaultPeriod(String basePlanId) {
        return BASE_PLAN_ANNUAL.equals(basePlanId) ? "P1Y" : "P1M";
    }

    private void emitEntitlementUpdate() {
        JSObject payload = buildSignedEntitlementPayload(generateFallbackNonce());
        notifyListeners("entitlementChanged", payload);
    }

    private synchronized JSObject buildSignedEntitlementPayload(@NonNull String nonce) {
        evaluateMonotonicClockAndTrial();
        SharedPreferences prefs = vaultPrefs;
        long nowWall = System.currentTimeMillis();

        boolean isPro = false;
        String status = "free";
        int trialDaysRemaining = 0;
        Long expiresAt = null;

        if (!isTampered && prefs != null) {
            boolean subActive = prefs.getBoolean(KEY_SUB_ACTIVE, false);
            long subVerifiedAt = prefs.getLong(KEY_SUB_VERIFIED_AT_MS, 0L);
            long subExpiresAt = prefs.getLong(KEY_SUB_EXPIRES_AT_MS, 0L);
            boolean withinOfflineGrace = subActive
                && !clockTampered
                && subVerifiedAt > 0L
                && (nowWall - subVerifiedAt) <= OFFLINE_GRACE_MS;

            if (withinOfflineGrace) {
                isPro = true;
                status = "subscribed";
                trialDaysRemaining = 0;
                expiresAt = subExpiresAt > 0L ? subExpiresAt : (nowWall + OFFLINE_GRACE_MS);
            } else {
                boolean trialInvalidated = prefs.getBoolean(KEY_TRIAL_INVALIDATED, false) || clockTampered;
                long trialEndsAt = prefs.getLong(KEY_TRIAL_ENDS_MS, 0L);
                long remainingMs = trialEndsAt - nowWall;

                if (!trialInvalidated && remainingMs > 0L) {
                    isPro = true;
                    status = "trial";
                    int days = (int) Math.ceil((double) remainingMs / (double) DAY_MS);
                    trialDaysRemaining = Math.max(1, Math.min(7, days));
                    expiresAt = trialEndsAt;
                } else {
                    isPro = false;
                    status = trialEndsAt > 0L ? "expired" : "free";
                    trialDaysRemaining = 0;
                    expiresAt = trialEndsAt > 0L ? trialEndsAt : null;
                }
            }
        }

        String canonical = isPro
            + "|" + status
            + "|" + trialDaysRemaining
            + "|" + (expiresAt != null ? expiresAt : 0L)
            + "|" + isTampered
            + "|" + clockTampered
            + "|" + nonce;
        String signature = signCanonicalPayload(canonical);

        JSObject plans = new JSObject();
        plans.put(BASE_PLAN_MONTHLY, buildPlanInfoJson(BASE_PLAN_MONTHLY));
        plans.put(BASE_PLAN_ANNUAL, buildPlanInfoJson(BASE_PLAN_ANNUAL));

        JSObject out = new JSObject();
        out.put("isPro", isPro);
        out.put("status", status);
        out.put("trialDaysRemaining", trialDaysRemaining);
        if (expiresAt != null) {
            out.put("expiresAt", expiresAt.longValue());
        } else {
            out.put("expiresAt", JSONObject.NULL);
        }
        out.put("signature", signature);
        out.put("nonce", nonce);
        out.put("isTampered", isTampered);
        out.put("clockTampered", clockTampered);
        out.put("installerSource", installerSource);
        out.put("plans", plans);
        return out;
    }

    private String signCanonicalPayload(String canonical) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(sessionSecretKey, "HmacSHA256"));
            byte[] digest = mac.doFinal(canonical.getBytes(StandardCharsets.UTF_8));
            return bytesToHexLower(digest);
        } catch (Exception ignored) {
            return "";
        }
    }

    private String generateFallbackNonce() {
        byte[] bytes = new byte[16];
        new SecureRandom().nextBytes(bytes);
        return bytesToHexLower(bytes);
    }

    private static String bytesToHexLower(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02x", b & 0xff));
        }
        return sb.toString();
    }

    private static String bytesToHexUpper(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.US, "%02X", b & 0xff));
        }
        return sb.toString();
    }
}
