package com.altaawon.invoiceauditor;

import android.app.Activity;
import android.content.Intent;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;

import java.util.Collections;

/**
 * Capacitor bridge for Google Drive authorization (scope drive.file only,
 * so the app can access only files it creates itself).
 *
 * Uses Google Identity Services AuthorizationClient: the first call shows
 * the Google account/consent UI; later calls return a fresh access token
 * silently while the user's grant stands, which is what makes automatic
 * backup uploads possible without a backend or client secret.
 *
 * Requires an Android OAuth client in Google Cloud Console registered with
 * this app's package name and signing-certificate SHA-1, the Drive API
 * enabled, and the drive.file scope on the OAuth consent screen.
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
                        // User consent (or account choice) is required.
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
        String token = call.getString("accessToken", "");
        if (token == null || token.isEmpty()) {
            call.resolve();
            return;
        }
        ClearTokenRequest request = ClearTokenRequest.builder().setToken(token).build();
        authClient().clearToken(request)
                .addOnSuccessListener(unused -> call.resolve())
                .addOnFailureListener(e -> call.resolve());
    }
}
