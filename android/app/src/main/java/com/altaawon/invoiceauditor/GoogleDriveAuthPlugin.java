package com.altaawon.invoiceauditor;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.PowerManager;
import android.provider.Settings;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;

import java.util.Collections;

/**
 * Capacitor bridge for Google Drive authorization (scope drive.file only,
 * so the app can access only files it creates itself) plus system helpers
 * for reliable cloud backups (battery optimization exemption and network/power
 * state).
 *
 * Uses Google Identity Services AuthorizationClient: the first call shows
 * the Google account/consent UI; later calls return a fresh access token
 * silently while the user's grant stands, which is what makes automatic
 * backup uploads possible without a backend or client secret.
 */
@CapacitorPlugin(name = "GoogleDriveAuth")
public class GoogleDriveAuthPlugin extends Plugin {
    private static final String DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
    private static final int REQUEST_DRIVE_AUTH = 7411;

    private PluginCall pendingCall;

    private AuthorizationClient authClient() {
        return Identity.getAuthorizationClient(getActivity());
    }

    private void resolveWithToken(PluginCall call, AuthorizationResult result) {
        String token = result != null ? result.getAccessToken() : null;
        if (token == null || token.isEmpty()) {
            call.reject("لم يتم الحصول على صلاحية الوصول إلى Google Drive.");
            return;
        }
        JSObject ret = new JSObject();
        ret.put("accessToken", token);
        call.resolve(ret);
    }

    @PluginMethod
    public void authorize(PluginCall call) {
        AuthorizationRequest request = AuthorizationRequest.builder()
                .setRequestedScopes(Collections.singletonList(new Scope(DRIVE_FILE_SCOPE)))
                .build();
        authClient().authorize(request)
                .addOnSuccessListener(result -> {
                    if (result.hasResolution()) {
                        pendingCall = call;
                        try {
                            getActivity().startIntentSenderForResult(
                                    result.getPendingIntent().getIntentSender(),
                                    REQUEST_DRIVE_AUTH,
                                    null, 0, 0, 0
                            );
                        } catch (Exception e) {
                            pendingCall = null;
                            call.reject("تعذّر فتح شاشة تفويض Google Drive: " + e.getMessage());
                        }
                    } else {
                        resolveWithToken(call, result);
                    }
                })
                .addOnFailureListener(e -> call.reject(
                        "تعذّر تفويض Google Drive: " + (e.getMessage() != null ? e.getMessage() : e.toString())
                ));
    }

    @PluginMethod
    public void switchAccount(PluginCall call) {
        // Re-runs AuthorizationClient with force offline/fresh resolution hint isn't
        // universally supported in GIS without a webClientId; triggering authorize()
        // cleanly keeps compatibility without adding extra Gradle dependencies.
        authorize(call);
    }

    @Override
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        super.handleOnActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_DRIVE_AUTH) {
            return;
        }
        PluginCall call = pendingCall;
        pendingCall = null;
        if (call == null) {
            return;
        }
        if (resultCode != Activity.RESULT_OK || data == null) {
            call.reject("تم إلغاء ربط حساب Google Drive.");
            return;
        }
        try {
            AuthorizationResult authResult =
                    authClient().getAuthorizationResultFromIntent(data);
            resolveWithToken(call, authResult);
        } catch (Exception e) {
            call.reject("تعذّر إكمال تفويض Google Drive: " + e.getMessage());
        }
    }

    @PluginMethod
    public void clearToken(PluginCall call) {
        // Local unlink only: the JS side drops its stored state. Revoking the
        // grant itself is done by the user in their Google account settings.
        call.resolve();
    }

    @PluginMethod
    public void getBatteryOptimizationStatus(PluginCall call) {
        try {
            Context ctx = getContext();
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            boolean ignoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            JSObject ret = new JSObject();
            ret.put("supported", true);
            ret.put("ignoring", ignoring);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("تعذّر فحص حالة توفير البطارية: " + e.getMessage());
        }
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        try {
            Context ctx = getContext();
            PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
            boolean alreadyIgnoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
            if (alreadyIgnoring) {
                JSObject ret = new JSObject();
                ret.put("opened", false);
                ret.put("ignoring", true);
                call.resolve(ret);
                return;
            }
            Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
            intent.setData(Uri.parse("package:" + ctx.getPackageName()));
            try {
                getActivity().startActivity(intent);
            } catch (Exception fallbackErr) {
                Intent listIntent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                getActivity().startActivity(listIntent);
            }
            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("ignoring", false);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("تعذّر فتح إعدادات البطارية: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getNetworkAndPowerStatus(PluginCall call) {
        try {
            Context ctx = getContext();
            boolean isOnline = false;
            boolean isWifi = false;
            ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm != null) {
                Network active = cm.getActiveNetwork();
                if (active != null) {
                    NetworkCapabilities caps = cm.getNetworkCapabilities(active);
                    if (caps != null) {
                        isOnline = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                        isWifi = caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
                    }
                }
            }
            BatteryManager bm = (BatteryManager) ctx.getSystemService(Context.BATTERY_SERVICE);
            boolean isCharging = bm != null && bm.isCharging();

            JSObject ret = new JSObject();
            ret.put("isOnline", isOnline);
            ret.put("isWifi", isWifi);
            ret.put("isCharging", isCharging);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("تعذّر قراءة حالة الشبكة والشحن: " + e.getMessage());
        }
    }
}
