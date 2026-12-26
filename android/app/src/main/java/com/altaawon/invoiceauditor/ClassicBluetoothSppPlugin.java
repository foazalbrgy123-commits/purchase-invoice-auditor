package com.altaawon.invoiceauditor;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.Set;
import java.util.UUID;

/**
 * Capacitor Native Bridge for Classic Bluetooth SPP (RFCOMM) thermal printers (e.g. RONGTA RPP300 / "فواز 2").
 * - Lists bonded/paired printers from Android settings
 * - Stores default MAC Address in SharedPreferences for instant auto-connect
 * - Streams 576px 1-bit ESC/POS bytes via ThermalPrintService (Foreground Service + PARTIAL_WAKE_LOCK + 2048B OutputStream)
 */
@CapacitorPlugin(
        name = "ClassicBluetoothSpp",
        permissions = {
                @Permission(
                        alias = "bluetooth",
                        strings = {
                                Manifest.permission.BLUETOOTH_CONNECT,
                                Manifest.permission.BLUETOOTH_SCAN
                        }
                ),
                @Permission(
                        alias = "notifications",
                        strings = {
                                Manifest.permission.POST_NOTIFICATIONS
                        }
                )
        }
)
public class ClassicBluetoothSppPlugin extends Plugin {
    private static final String PREFS_NAME = "pia_classic_bt";
    private static final String KEY_ADDRESS = "default_mac_address";
    private static final String KEY_NAME = "default_printer_name";

    private BluetoothAdapter getAdapter() {
        BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        if (bm != null && bm.getAdapter() != null) {
            return bm.getAdapter();
        }
        return BluetoothAdapter.getDefaultAdapter();
    }

    private SharedPreferences getPrefs() {
        return getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private boolean hasBluetoothConnectPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void ensurePermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !hasBluetoothConnectPermission()) {
            requestPermissionForAlias("bluetooth", call, "bluetoothPermsCallback");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean hasNotif = ContextCompat.checkSelfPermission(
                    getContext(),
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
            if (!hasNotif) {
                requestPermissionForAlias("notifications", call, "notifPermsCallback");
                return;
            }
        }
        JSObject ret = new JSObject();
        ret.put("granted", true);
        ret.put("bluetoothGranted", hasBluetoothConnectPermission());
        call.resolve(ret);
    }

    @PermissionCallback
    private void bluetoothPermsCallback(PluginCall call) {
        boolean granted = hasBluetoothConnectPermission();
        if (granted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            boolean hasNotif = ContextCompat.checkSelfPermission(
                    getContext(),
                    Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED;
            if (!hasNotif) {
                requestPermissionForAlias("notifications", call, "notifPermsCallback");
                return;
            }
        }
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        ret.put("bluetoothGranted", granted);
        call.resolve(ret);
    }

    @PermissionCallback
    private void notifPermsCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasBluetoothConnectPermission());
        ret.put("bluetoothGranted", hasBluetoothConnectPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void getPairedDevices(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            requestPermissionForAlias("bluetooth", call, "pairedDevicesPermCallback");
            return;
        }
        resolvePairedDevices(call);
    }

    @PermissionCallback
    private void pairedDevicesPermCallback(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            call.reject("يجب منح صلاحية البلوتوث (الأجهزة القريبة) لعرض الطابعات المقترنة.");
            return;
        }
        resolvePairedDevices(call);
    }

    private void resolvePairedDevices(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("هذا الجهاز لا يدعم البلوتوث الكلاسيكي.");
            return;
        }

        JSArray list = new JSArray();
        try {
            Set<BluetoothDevice> bonded = adapter.getBondedDevices();
            if (bonded != null) {
                for (BluetoothDevice device : bonded) {
                    JSObject item = new JSObject();
                    String name = device.getName();
                    item.put("name", (name != null && !name.trim().isEmpty()) ? name.trim() : "جهاز بلوتوث");
                    item.put("address", device.getAddress());
                    item.put("bonded", true);
                    list.put(item);
                }
            }
        } catch (SecurityException ex) {
            call.reject("تم رفض الوصول لقائمة الأجهزة المقترنة: " + ex.getMessage());
            return;
        }

        JSObject ret = new JSObject();
        ret.put("enabled", adapter.isEnabled());
        ret.put("devices", list);
        call.resolve(ret);
    }

    @PluginMethod
    public void getSavedPrinter(PluginCall call) {
        SharedPreferences prefs = getPrefs();
        String address = prefs.getString(KEY_ADDRESS, "");
        String name = prefs.getString(KEY_NAME, "");
        JSObject ret = new JSObject();
        ret.put("address", address);
        ret.put("name", name);
        ret.put("connected", ThermalPrintService.isConnectedTo(address));
        call.resolve(ret);
    }

    @PluginMethod
    public void saveDefaultPrinter(PluginCall call) {
        String address = call.getString("address", "").trim();
        String name = call.getString("name", "").trim();
        if (address.isEmpty()) {
            call.reject("عنوان MAC غير صالح.");
            return;
        }
        getPrefs().edit()
                .putString(KEY_ADDRESS, address)
                .putString(KEY_NAME, name.isEmpty() ? address : name)
                .apply();
        JSObject ret = new JSObject();
        ret.put("address", address);
        ret.put("name", name.isEmpty() ? address : name);
        call.resolve(ret);
    }

    @PluginMethod
    public void clearDefaultPrinter(PluginCall call) {
        ThermalPrintService.disconnectPersistentSocket();
        getPrefs().edit().remove(KEY_ADDRESS).remove(KEY_NAME).apply();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        ThermalPrintService.disconnectPersistentSocket();
        JSObject ret = new JSObject();
        ret.put("ok", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void printEscPos(PluginCall call) {
        if (!hasBluetoothConnectPermission()) {
            call.reject("يرجى منح صلاحية البلوتوث (BLUETOOTH_CONNECT) أولاً.");
            return;
        }

        String base64 = call.getString("dataBase64", "");
        if (base64 == null || base64.isEmpty()) {
            call.reject("بيانات ESC/POS فارغة.");
            return;
        }

        SharedPreferences prefs = getPrefs();
        String address = call.getString("address", prefs.getString(KEY_ADDRESS, "")).trim();
        String name = call.getString("name", prefs.getString(KEY_NAME, "")).trim();
        if (address.isEmpty()) {
            call.reject("NO_DEFAULT_PRINTER");
            return;
        }

        // Persist default printer automatically if passed explicitly
        if (!address.equalsIgnoreCase(prefs.getString(KEY_ADDRESS, ""))) {
            prefs.edit()
                    .putString(KEY_ADDRESS, address)
                    .putString(KEY_NAME, name.isEmpty() ? address : name)
                    .apply();
        }

        final byte[] escPosBytes;
        try {
            escPosBytes = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException ex) {
            call.reject("صيغة بيانات الطباعة غير صالحة (Base64).");
            return;
        }

        final String jobId = UUID.randomUUID().toString();
        final String targetName = name.isEmpty() ? address : name;

        ThermalPrintService.PrintJob job = new ThermalPrintService.PrintJob(
                jobId,
                address,
                targetName,
                escPosBytes,
                new ThermalPrintService.PrintJobListener() {
                    @Override
                    public void onProgress(int sent, int total, int percent) {
                        JSObject ev = new JSObject();
                        ev.put("jobId", jobId);
                        ev.put("sent", sent);
                        ev.put("total", total);
                        ev.put("percent", percent);
                        ev.put("chunkSize", ThermalPrintService.STREAM_CHUNK_SIZE);
                        notifyListeners("printProgress", ev);
                    }

                    @Override
                    public void onSuccess(int bytesSent, long durationMs) {
                        JSObject ev = new JSObject();
                        ev.put("jobId", jobId);
                        ev.put("bytesSent", bytesSent);
                        ev.put("durationMs", durationMs);
                        ev.put("chunkSize", ThermalPrintService.STREAM_CHUNK_SIZE);
                        ev.put("address", address);
                        ev.put("name", targetName);
                        notifyListeners("printComplete", ev);

                        JSObject res = new JSObject();
                        res.put("ok", true);
                        res.put("bytesSent", bytesSent);
                        res.put("durationMs", durationMs);
                        res.put("chunkSize", ThermalPrintService.STREAM_CHUNK_SIZE);
                        res.put("address", address);
                        res.put("name", targetName);
                        call.resolve(res);
                    }

                    @Override
                    public void onError(String message) {
                        JSObject ev = new JSObject();
                        ev.put("jobId", jobId);
                        ev.put("message", message);
                        notifyListeners("printError", ev);
                        call.reject(message);
                    }
                }
        );

        ThermalPrintService.enqueuePrintJob(getContext(), job);
    }
}
