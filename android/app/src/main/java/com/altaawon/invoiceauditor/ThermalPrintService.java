package com.altaawon.invoiceauditor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.io.IOException;
import java.io.OutputStream;
import java.lang.reflect.Method;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Android Foreground Service for ultra-fast Classic Bluetooth SPP (RFCOMM) thermal printing.
 * Runs inside a background worker thread with PARTIAL_WAKE_LOCK so receipts complete reliably
 * in 1–2 seconds even if the screen turns off or the user exits the app.
 */
public class ThermalPrintService extends Service {
    private static final String TAG = "ThermalPrintService";
    public static final String CHANNEL_ID = "thermal_print_channel";
    private static final int NOTIFICATION_ID = 4108;

    // Standard Classic Bluetooth Serial Port Profile (SPP) UUID
    public static final UUID SPP_UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    // Direct OutputStream chunk size: 2048 bytes with zero artificial delay
    public static final int STREAM_CHUNK_SIZE = 2048;

    public interface PrintJobListener {
        void onProgress(int sent, int total, int percent);
        void onSuccess(int bytesSent, long durationMs);
        void onError(String message);
    }

    public static class PrintJob {
        public final String jobId;
        public final String macAddress;
        public final String printerName;
        public final byte[] escPosBytes;
        public final PrintJobListener listener;

        public PrintJob(String jobId, String macAddress, String printerName, byte[] escPosBytes, PrintJobListener listener) {
            this.jobId = jobId;
            this.macAddress = macAddress;
            this.printerName = printerName;
            this.escPosBytes = escPosBytes;
            this.listener = listener;
        }
    }

    private static final ConcurrentLinkedQueue<PrintJob> JOB_QUEUE = new ConcurrentLinkedQueue<>();
    private static final AtomicInteger ACTIVE_OR_QUEUED = new AtomicInteger(0);
    private static final Object SOCKET_LOCK = new Object();

    private static BluetoothSocket sSocket = null;
    private static OutputStream sOutputStream = null;
    private static String sConnectedAddress = null;

    private ExecutorService executor;
    private PowerManager.WakeLock wakeLock;
    private volatile boolean isDraining = false;

    public static void enqueuePrintJob(Context context, PrintJob job) {
        JOB_QUEUE.add(job);
        ACTIVE_OR_QUEUED.incrementAndGet();
        Intent intent = new Intent(context, ThermalPrintService.class);
        ContextCompat.startForegroundService(context, intent);
    }

    public static void disconnectPersistentSocket() {
        synchronized (SOCKET_LOCK) {
            closeSocketLocked();
        }
    }

    public static boolean isConnectedTo(String macAddress) {
        synchronized (SOCKET_LOCK) {
            return sSocket != null
                    && sSocket.isConnected()
                    && sOutputStream != null
                    && macAddress != null
                    && macAddress.equalsIgnoreCase(sConnectedAddress);
        }
    }

    public static int getPendingCount() {
        return ACTIVE_OR_QUEUED.get();
    }

    private static void closeSocketLocked() {
        if (sOutputStream != null) {
            try {
                sOutputStream.close();
            } catch (IOException ignored) {
            }
            sOutputStream = null;
        }
        if (sSocket != null) {
            try {
                sSocket.close();
            } catch (IOException ignored) {
            }
            sSocket = null;
        }
        sConnectedAddress = null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        executor = Executors.newSingleThreadExecutor();
        createNotificationChannel();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "com.altaawon.invoiceauditor:ThermalPrintWakeLock"
            );
            wakeLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundSafe("جاري طباعة الفاتورة...");
        acquireWakeLock();
        scheduleDrain();
        return START_NOT_STICKY;
    }

    private void startForegroundSafe(String contentText) {
        Notification notification = buildNotification(contentText);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void updateNotification(String contentText) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(contentText));
        }
    }

    private Notification buildNotification(String contentText) {
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setContentTitle("مدقق الفواتير والكاشير")
                .setContentText(contentText)
                .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .build();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "طباعة الفواتير الحرارية",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("إشعار خدمة الطباعة عبر البلوتوث الكلاسيكي في الخلفية");
            channel.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) {
                // Safety timeout: 2 minutes max per batch
                wakeLock.acquire(120_000L);
            }
        } catch (Exception e) {
            Log.w(TAG, "WakeLock acquire failed", e);
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception e) {
            Log.w(TAG, "WakeLock release failed", e);
        }
    }

    private void scheduleDrain() {
        if (isDraining) return;
        isDraining = true;
        executor.execute(() -> {
            try {
                PrintJob job;
                while ((job = JOB_QUEUE.poll()) != null) {
                    processSingleJob(job);
                    ACTIVE_OR_QUEUED.decrementAndGet();
                }
            } finally {
                isDraining = false;
                // Re-check queue atomically to avoid leaving a late job stranded
                if (!JOB_QUEUE.isEmpty()) {
                    scheduleDrain();
                } else {
                    ACTIVE_OR_QUEUED.set(0);
                    releaseWakeLock();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        stopForeground(STOP_FOREGROUND_REMOVE);
                    } else {
                        stopForeground(true);
                    }
                    stopSelf();
                }
            }
        });
    }

    private BluetoothAdapter getBluetoothAdapter() {
        BluetoothManager bm = (BluetoothManager) getSystemService(Context.BLUETOOTH_SERVICE);
        if (bm != null && bm.getAdapter() != null) {
            return bm.getAdapter();
        }
        return BluetoothAdapter.getDefaultAdapter();
    }

    private OutputStream ensureConnectedOutputStream(String macAddress) throws IOException {
        synchronized (SOCKET_LOCK) {
            if (sSocket != null && sSocket.isConnected() && sOutputStream != null
                    && macAddress.equalsIgnoreCase(sConnectedAddress)) {
                return sOutputStream;
            }

            closeSocketLocked();

            BluetoothAdapter adapter = getBluetoothAdapter();
            if (adapter == null) {
                throw new IOException("الجهاز لا يدعم البلوتوث الكلاسيكي.");
            }
            if (!adapter.isEnabled()) {
                throw new IOException("البلوتوث مغلق — يرجى تفعيل البلوتوث أولاً.");
            }

            // Always cancel discovery before RFCOMM connect for speed and stability
            try {
                if (adapter.isDiscovering()) {
                    adapter.cancelDiscovery();
                }
            } catch (SecurityException ignored) {
            }

            BluetoothDevice device = adapter.getRemoteDevice(macAddress);
            BluetoothSocket socket = null;

            try {
                socket = device.createRfcommSocketToServiceRecord(SPP_UUID);
                socket.connect();
            } catch (IOException primaryEx) {
                Log.w(TAG, "Standard SPP connect failed, trying RFCOMM channel 1 fallback", primaryEx);
                if (socket != null) {
                    try {
                        socket.close();
                    } catch (IOException ignored) {
                    }
                }
                try {
                    Method m = device.getClass().getMethod("createRfcommSocket", int.class);
                    socket = (BluetoothSocket) m.invoke(device, 1);
                    if (socket != null) {
                        socket.connect();
                    } else {
                        throw primaryEx;
                    }
                } catch (Exception fallbackEx) {
                    if (socket != null) {
                        try {
                            socket.close();
                        } catch (IOException ignored) {
                        }
                    }
                    throw new IOException("تعذر الاتصال بالطابعة (" + macAddress + "): " + primaryEx.getMessage(), primaryEx);
                }
            }

            sSocket = socket;
            sOutputStream = socket.getOutputStream();
            sConnectedAddress = macAddress;
            return sOutputStream;
        }
    }

    private void processSingleJob(PrintJob job) {
        long start = System.currentTimeMillis();
        String label = (job.printerName != null && !job.printerName.isEmpty())
                ? "جاري طباعة الفاتورة... (" + job.printerName + ")"
                : "جاري طباعة الفاتورة...";
        updateNotification(label);

        try {
            byte[] data = job.escPosBytes;
            if (data == null || data.length == 0) {
                throw new IOException("بيانات الطباعة فارغة.");
            }

            IOException lastErr = null;
            for (int attempt = 0; attempt < 2; attempt++) {
                try {
                    OutputStream out = ensureConnectedOutputStream(job.macAddress);
                    int total = data.length;
                    int offset = 0;

                    while (offset < total) {
                        int count = Math.min(STREAM_CHUNK_SIZE, total - offset);
                        out.write(data, offset, count);
                        offset += count;
                        if (job.listener != null) {
                            int pct = (int) Math.round((offset * 100.0) / total);
                            job.listener.onProgress(offset, total, pct);
                        }
                    }
                    out.flush();

                    long duration = System.currentTimeMillis() - start;
                    if (job.listener != null) {
                        job.listener.onSuccess(total, duration);
                    }
                    return;
                } catch (IOException ioEx) {
                    lastErr = ioEx;
                    Log.w(TAG, "SPP write attempt " + (attempt + 1) + " failed", ioEx);
                    synchronized (SOCKET_LOCK) {
                        closeSocketLocked();
                    }
                }
            }

            if (job.listener != null) {
                job.listener.onError(lastErr != null ? lastErr.getMessage() : "فشل إرسال البيانات للطابعة");
            }
        } catch (SecurityException secEx) {
            if (job.listener != null) {
                job.listener.onError("لم تُمنح صلاحية البلوتوث (BLUETOOTH_CONNECT) — اسمح للتطبيق بالوصول للأجهزة القريبة.");
            }
        } catch (Exception ex) {
            if (job.listener != null) {
                job.listener.onError(ex.getMessage() != null ? ex.getMessage() : "خطأ غير متوقع أثناء الطباعة.");
            }
        }
    }

    @Override
    public void onDestroy() {
        releaseWakeLock();
        if (executor != null) {
            executor.shutdownNow();
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
