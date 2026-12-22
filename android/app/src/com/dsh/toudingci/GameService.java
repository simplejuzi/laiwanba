package com.dsh.toudingci;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/** 前台服务：把本地服务跑起来并尽量不被系统杀掉。 */
public class GameService extends Service {

    public static final String ACTION_START = "com.dsh.toudingci.START";
    public static final String ACTION_STOP = "com.dsh.toudingci.STOP";
    public static final String CHANNEL_ID = "toudingci";
    public static final int NOTIFY_ID = 1001;
    public static final int PORT = 3210;

    public static volatile boolean running = false;
    public static volatile boolean starting = false;
    public static volatile String lastError = "";
    public static volatile int activePort = 0;

    private GameServer server;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            shutdown();
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }
        Diag.log(this, "onStartCommand action=" + action);
        try {
            ensureChannel();
            startForeground(NOTIFY_ID, notification("正在启动…"));
            Diag.log(this, "startForeground 成功");
        } catch (Throwable t) {
            Diag.error(this, "startForeground 失败（继续尝试起服务）", t);
            lastError = "前台通知失败：" + t;
        }
        if (!running && !starting) startServer();
        return START_NOT_STICKY;
    }

    private void startServer() {
        starting = true;
        lastError = "";
        acquireLocks();
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    Diag.log(getApplicationContext(), "开始创建服务…");
                    GameServer s = new GameServer(getApplicationContext(), PORT);
                    s.start();
                    server = s;
                    activePort = s.port();
                    running = true;
                    starting = false;
                    Diag.log(getApplicationContext(), "服务已启动，端口 " + activePort);
                    updateNotification("运行中 · 端口 " + activePort);
                    startHeartbeat();
                } catch (Throwable t) {
                    lastError = t.getMessage() == null ? t.toString() : t.getMessage();
                    running = false;
                    starting = false;
                    Diag.error(getApplicationContext(), "服务启动失败", t);
                    updateNotification("启动失败：" + lastError);
                }
            }
        }, "game-server").start();
    }

    private Thread heartbeat;

    private void startHeartbeat() {
        if (heartbeat != null) return;
        heartbeat = new Thread(new Runnable() {
            @Override
            public void run() {
                int n = 0;
                while (running) {
                    try {
                        Thread.sleep(30000);
                    } catch (InterruptedException e) {
                        return;
                    }
                    n++;
                    Diag.log(getApplicationContext(), "心跳 " + n + " · 端口 " + activePort);
                }
            }
        }, "heartbeat");
        heartbeat.setDaemon(true);
        heartbeat.start();
    }

    private void shutdown() {
        running = false;
        starting = false;
        if (server != null) {
            try { server.stop(); } catch (Throwable ignored) { }
            server = null;
        }
        releaseLocks();
    }

    @Override
    public void onDestroy() {
        shutdown();
        super.onDestroy();
    }

    // ---------------- 通知 ----------------

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "头顶词服务", NotificationManager.IMPORTANCE_LOW);
        ch.setDescription("房间服务运行状态");
        ch.setShowBadge(false);
        ch.setSound(null, null);
        nm.createNotificationChannel(ch);
    }

    private Notification notification(String text) {
        Intent open = new Intent(this, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, flags);

        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            b = new Notification.Builder(this, CHANNEL_ID);
        } else {
            b = new Notification.Builder(this);
        }
        b.setContentTitle("来玩吧")
                .setContentText(text)
                .setSmallIcon(R.drawable.ic_stat_word)
                .setOngoing(true)
                .setContentIntent(pi)
                .setPriority(Notification.PRIORITY_LOW);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) b.setVisibility(Notification.VISIBILITY_PUBLIC);
        return b.build();
    }

    private void updateNotification(String text) {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.notify(NOTIFY_ID, notification(text));
        } catch (Throwable ignored) { }
    }

    // ---------------- 唤醒锁 ----------------

    private void acquireLocks() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "toudingci:server");
                wakeLock.setReferenceCounted(false);
                wakeLock.acquire();
            }
        } catch (Throwable ignored) { }
        try {
            WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            if (wm != null) {
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "toudingci:wifi");
                wifiLock.setReferenceCounted(false);
                wifiLock.acquire();
            }
        } catch (Throwable ignored) { }
    }

    private void releaseLocks() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Throwable ignored) { }
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Throwable ignored) { }
        wakeLock = null;
        wifiLock = null;
    }
}
