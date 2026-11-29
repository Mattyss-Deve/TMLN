package com.chronomap.app;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ChronoBillingPlugin.class);
        super.onCreate(savedInstanceState);
        // Disable remote WebView inspection on all non-debug release builds
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
    }
}
