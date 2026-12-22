package com.dsh.toudingci;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.os.Bundle;
import java.io.File;
import android.widget.Toast;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;

/** 控制台：一个 WebView 装下原生控制页和游戏页面。 */
public class MainActivity extends Activity {

    private WebView web;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new Bridge(), "Android");
        setContentView(web);
        web.loadUrl("file:///android_asset/console.html");
        Diag.log(this, "MainActivity.onCreate");

        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler(new Thread.UncaughtExceptionHandler() {
            @Override
            public void uncaughtException(Thread t, Throwable e) {
                Diag.error(MainActivity.this, "未捕获异常 thread=" + t.getName(), e);
                if (prev != null) prev.uncaughtException(t, e);
            }
        });

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null && web.getUrl() != null && web.getUrl().startsWith("http")) return;
        SharedPreferences sp = getSharedPreferences("toudingci", MODE_PRIVATE);
        if (!sp.getBoolean("userStopped", false) && !GameService.running && !GameService.starting) {
            Diag.log(this, "onResume 自动开服");
            startServiceAction(GameService.ACTION_START);
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    /** 在 下载/DSH-Go/ 里找 来玩吧.apk（Android 10+ 走 MediaStore）。 */
    private File findUpdateApk() {
        String name = "来玩吧.apk";
        try {
            if (android.os.Build.VERSION.SDK_INT >= 29) {
                android.net.Uri collection = android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI;
                String[] proj = {android.provider.MediaStore.Downloads._ID};
                String sel = android.provider.MediaStore.Downloads.DISPLAY_NAME + "=?";
                android.database.Cursor c = getContentResolver().query(collection, proj, sel, new String[]{name}, null);
                if (c != null) {
                    try {
                        if (c.moveToFirst()) {
                            long id = c.getLong(0);
                            java.io.File cache = new java.io.File(getCacheDir(), "update.apk");
                            java.io.InputStream in = getContentResolver()
                                    .openInputStream(android.content.ContentUris.withAppendedId(collection, id));
                            if (in != null) {
                                java.io.OutputStream out = new java.io.FileOutputStream(cache);
                                byte[] buf = new byte[8192];
                                int n;
                                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                                out.close();
                                in.close();
                                return cache;
                            }
                        }
                    } finally {
                        c.close();
                    }
                }
            }
            File legacy = new File(android.os.Environment.getExternalStoragePublicDirectory(
                    android.os.Environment.DIRECTORY_DOWNLOADS), "DSH-Go/" + name);
            if (legacy.exists()) return legacy;
        } catch (Exception ignored) {
        }
        File cache = new File(getCacheDir(), "update.apk");
        return cache.exists() ? cache : null;
    }

    private void copyFile(File src, File dst) throws java.io.IOException {
        if (src.equals(dst)) return;
        java.io.InputStream in = new java.io.FileInputStream(src);
        java.io.OutputStream out = new java.io.FileOutputStream(dst);
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        out.close();
        in.close();
    }

    private void startServiceAction(String action) {
        Intent i = new Intent(this, GameService.class);
        i.setAction(action);
        try {
            startService(i);
            Diag.log(this, "startService 成功 action=" + action);
            return;
        } catch (Throwable t) {
            Diag.error(this, "startService 失败，改用 startForegroundService", t);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                startForegroundService(i);
                Diag.log(this, "startForegroundService 成功 action=" + action);
            } catch (Throwable t) {
                Diag.error(this, "startForegroundService 也失败", t);
            }
        }
    }

    public class Bridge {

        @JavascriptInterface
        public void start() {
            getSharedPreferences("toudingci", MODE_PRIVATE).edit().putBoolean("userStopped", false).apply();
            runOnUiThread(new Runnable() { @Override public void run() { startServiceAction(GameService.ACTION_START); } });
        }

        @JavascriptInterface
        public void stop() {
            getSharedPreferences("toudingci", MODE_PRIVATE).edit().putBoolean("userStopped", true).apply();
            runOnUiThread(new Runnable() { @Override public void run() { startServiceAction(GameService.ACTION_STOP); } });
        }

        @JavascriptInterface
        public void requestBatteryExemption() {
            try {
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                if (pm != null && pm.isIgnoringBatteryOptimizations(getPackageName())) {
                    Diag.log(MainActivity.this, "已经在电池白名单里");
                    return;
                }
                Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
                Diag.log(MainActivity.this, "请求忽略电池优化");
            } catch (Throwable t) {
                Diag.error(MainActivity.this, "请求电池白名单失败，打开电池设置", t);
                try {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                } catch (Throwable ignored) { }
            }
        }

        @JavascriptInterface
        public void openAppSettings() {
            try {
                Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                i.setData(Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Throwable ignored) { }
        }

        @JavascriptInterface
        public String updateInfo() {
            try {
                JSONObject o = new JSONObject();
                File apk = findUpdateApk();
                o.put("found", apk != null);
                o.put("name", apk != null ? apk.getName() : "");
                o.put("size", apk != null ? apk.length() : 0);
                if (android.os.Build.VERSION.SDK_INT >= 26) {
                    o.put("canInstall", getPackageManager().canRequestPackageInstalls());
                } else {
                    o.put("canInstall", true);
                }
                return o.toString();
            } catch (Exception e) {
                return "{\"found\":false,\"canInstall\":false}";
            }
        }

        @JavascriptInterface
        public void installUpdate() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        if (android.os.Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                            Intent i = new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    android.net.Uri.parse("package:" + getPackageName()));
                            startActivity(i);
                            return;
                        }
                        File apk = findUpdateApk();
                        if (apk == null) {
                            Toast.makeText(MainActivity.this, "没找到安装包，先把它放到 下载/DSH-Go/ 里", Toast.LENGTH_LONG).show();
                            return;
                        }
                        File cache = new File(getCacheDir(), "update.apk");
                        copyFile(apk, cache);
                        ApkProvider.setSharedFile(cache);
                        Intent intent = new Intent(Intent.ACTION_VIEW);
                        intent.setDataAndType(ApkProvider.uriFor(cache), "application/vnd.android.package-archive");
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "启动安装失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public String status() {
            try {
                JSONObject o = new JSONObject();
                o.put("running", GameService.running);
                o.put("starting", GameService.starting);
                o.put("port", GameService.activePort > 0 ? GameService.activePort : GameService.PORT);
                o.put("error", GameService.lastError);
                o.put("addresses", addresses());
                PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
                o.put("batteryOk", pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()));
                return o.toString();
            } catch (Exception e) {
                return "{\"running\":false,\"port\":3210,\"addresses\":[]}";
            }
        }

        @JavascriptInterface
        public void openGame() {
            final int port = GameService.activePort > 0 ? GameService.activePort : GameService.PORT;
            runOnUiThread(new Runnable() { @Override public void run() { web.loadUrl("http://127.0.0.1:" + port + "/?host=1"); } });
        }

        @JavascriptInterface
        public void openConsole() {
            runOnUiThread(new Runnable() { @Override public void run() { web.loadUrl("file:///android_asset/console.html"); } });
        }

        @JavascriptInterface
        public void openExternal(String url) {
            try {
                Intent i = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url));
                startActivity(i);
            } catch (Throwable ignored) { }
        }
    }

    private JSONArray addresses() {
        JSONArray arr = new JSONArray();
        List<String[]> list = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface ni = ifaces.nextElement();
                if (!ni.isUp() || ni.isLoopback()) continue;
                String name = ni.getName() == null ? "" : ni.getName();
                Enumeration<InetAddress> addrs = ni.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress a = addrs.nextElement();
                    if (!(a instanceof Inet4Address)) continue;
                    String ip = a.getHostAddress();
                    if (ip == null || ip.startsWith("127.")) continue;
                    list.add(new String[]{name, ip});
                }
            }
        } catch (Throwable ignored) { }
        list.sort(new java.util.Comparator<String[]>() { @Override public int compare(String[] a, String[] b) { return score(a[0], a[1]) - score(b[0], b[1]); } });
        int port = GameService.activePort > 0 ? GameService.activePort : GameService.PORT;
        for (String[] c : list) {
            try {
                JSONObject o = new JSONObject();
                o.put("name", c[0]);
                o.put("ip", c[1]);
                o.put("url", "http://" + c[1] + ":" + port);
                o.put("mobile", c[0].toLowerCase(Locale.ROOT).startsWith("rmnet"));
                arr.put(o);
            } catch (Exception ignored) { }
        }
        return arr;
    }

    private static int score(String name, String ip) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("pdp")) return 8;
        if (n.startsWith("ap") || n.contains("wlan") || n.contains("wifi") || n.contains("swlan")) return 0;
        if (ip.startsWith("192.168.")) return 1;
        if (ip.startsWith("10.")) return 3;
        if (ip.startsWith("169.254.")) return 9;
        return 5;
    }
}
