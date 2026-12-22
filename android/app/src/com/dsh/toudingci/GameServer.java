package com.dsh.toudingci;

import android.content.Context;
import android.graphics.Bitmap;

import com.google.zxing.BarcodeFormat;
import com.google.zxing.EncodeHintType;
import com.google.zxing.qrcode.QRCodeWriter;
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** 本机 HTTP + WebSocket 服务，直接跑在 App 进程里。 */
public class GameServer implements Hub.LanProvider {

    private static final String WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

    public interface AssetSource { InputStream open(String name) throws IOException; }
    public interface QrProvider { byte[] png(String text); }

    private final AssetSource assetSource;
    private final QrProvider qrProvider;
    private final int startPort;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket server;
    private Hub hub;
    private WordBank bank;
    private Deck deck;
    private ScheduledExecutorService scheduler;
    private volatile int port = 0;
    private volatile String lastError = "";

    public GameServer(final Context ctx, int startPort) {
        this(new AssetSource() {
            @Override public InputStream open(String name) throws IOException {
                return ctx.getApplicationContext().getAssets().open(name);
            }
        }, startPort, new QrProvider() {
            @Override public byte[] png(String text) { return renderQrPng(text); }
        });
    }

    public GameServer(AssetSource assets, int startPort, QrProvider qr) {
        this.assetSource = assets;
        this.startPort = startPort;
        this.qrProvider = qr;
    }

    public int port() { return port; }

    public String lastError() { return lastError; }

    public void start() throws Exception {
        bank = new WordBank(assetSource.open("data/words.txt"));
        deck = new Deck(assetSource);
        hub = new Hub(bank, deck, this);

        int p = startPort;
        ServerSocket ss = null;
        for (int i = 0; i < 20; i++) {
            try {
                ss = new ServerSocket(p);
                break;
            } catch (IOException e) {
                p++;
            }
        }
        if (ss == null) throw new IOException("端口都被占用了");
        server = ss;
        port = p;
        running.set(true);

        scheduler = Executors.newSingleThreadScheduledExecutor();
        scheduler.scheduleAtFixedRate(new Runnable() {
            @Override public void run() {
                try { hub.tick(); } catch (Throwable ignored) { }
            }
        }, 250, 250, TimeUnit.MILLISECONDS);

        scheduler.scheduleAtFixedRate(new Runnable() {
            @Override public void run() {
                try { hub.cleanup(); } catch (Throwable ignored) { }
            }
        }, 5, 5, TimeUnit.MINUTES);

        pool.submit(new Runnable() {
            @Override public void run() {
                while (running.get()) {
                    try {
                        final Socket s = server.accept();
                        pool.submit(new Runnable() {
                            @Override public void run() { handle(s); }
                        });
                    } catch (IOException e) {
                        if (running.get()) lastError = "accept: " + e.getMessage();
                        break;
                    }
                }
            }
        });
    }

    public void stop() {
        running.set(false);
        try { if (server != null) server.close(); } catch (IOException ignored) { }
        if (scheduler != null) scheduler.shutdownNow();
        pool.shutdownNow();
        server = null;
    }

    // ---------------- 连接处理 ----------------

    private void handle(Socket socket) {
        try {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(0);
            InputStream in = socket.getInputStream();
            OutputStream out = socket.getOutputStream();

            byte[] head = readHead(in);
            if (head == null) { socket.close(); return; }
            String request = new String(head, StandardCharsets.UTF_8);
            String[] lines = request.split("\r\n");
            if (lines.length == 0) { socket.close(); return; }

            String[] first = lines[0].split(" ");
            if (first.length < 2) { socket.close(); return; }
            String method = first[0];
            String path = first[1];
            int q = path.indexOf('?');
            String query = q >= 0 ? path.substring(q + 1) : "";
            if (q >= 0) path = path.substring(0, q);

            Map<String, String> headers = new HashMap<>();
            for (int i = 1; i < lines.length; i++) {
                int c = lines[i].indexOf(':');
                if (c > 0) headers.put(lines[i].substring(0, c).trim().toLowerCase(Locale.ROOT),
                        lines[i].substring(c + 1).trim());
            }

            if ("/ws".equals(path)) {
                String key = headers.get("sec-websocket-key");
                if (key == null) { writeText(out, 400, "text/plain; charset=utf-8", "bad ws"); socket.close(); return; }
                String accept = base64(
                        MessageDigest.getInstance("SHA-1").digest((key + WS_GUID).getBytes(StandardCharsets.UTF_8)));
                String resp = "HTTP/1.1 101 Switching Protocols\r\n"
                        + "Upgrade: websocket\r\n"
                        + "Connection: Upgrade\r\n"
                        + "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
                out.write(resp.getBytes(StandardCharsets.UTF_8));
                out.flush();
                Ws ws = new Ws(socket, in, out, hub);
                ws.readLoop();
                return;
            }

            if (!"GET".equals(method) && !"HEAD".equals(method)) {
                writeText(out, 405, "text/plain; charset=utf-8", "Method not allowed");
                socket.close();
                return;
            }
            boolean headOnly = "HEAD".equals(method);

            if ("/api/health".equals(path)) {
                JObj o = new JObj();
                o.put("ok", true);
                o.put("app", "来玩吧");
                o.put("rooms", hub.roomCount());
                o.put("port", port);
                o.put("words", bank.size());
                o.put("now", System.currentTimeMillis());
                writeText(out, 200, "application/json; charset=utf-8", o.toString(), headOnly);
                socket.close();
                return;
            }

            if ("/api/rooms".equals(path)) {
                writeText(out, 200, "application/json; charset=utf-8", hub.roomsInfo(), headOnly);
                socket.close();
                return;
            }

            if ("/api/room".equals(path)) {
                String code = queryParam(query, "code");
                String body = hub.roomInfo(code);
                writeText(out, 200, "application/json; charset=utf-8", body, headOnly);
                socket.close();
                return;
            }

            if ("/api/qr.png".equals(path) || "/api/qr".equals(path) || "/api/qr.svg".equals(path)) {
                String text = queryParam(query, "text");
                if (text == null || text.isEmpty() || text.length() > 500) {
                    writeText(out, 400, "text/plain; charset=utf-8", "Missing text");
                    socket.close();
                    return;
                }
                byte[] png = qrProvider == null ? null : qrProvider.png(text);
                if (png == null) {
                    writeText(out, 500, "text/plain; charset=utf-8", "QR error");
                } else {
                    writeBytes(out, 200, "image/png", png, headOnly);
                }
                socket.close();
                return;
            }

            String asset = assetFor(path);
            if (asset == null) {
                writeText(out, 404, "text/plain; charset=utf-8", "Not found");
                socket.close();
                return;
            }
            byte[] body;
            try {
                body = readAsset(asset);
            } catch (IOException e) {
                writeText(out, 404, "text/plain; charset=utf-8", "Not found");
                socket.close();
                return;
            }
            writeBytes(out, 200, mimeFor(asset), body, headOnly);
            socket.close();
        } catch (Exception e) {
            try { socket.close(); } catch (IOException ignored) { }
        }
    }

    private static String assetFor(String path) {
        switch (path) {
            case "/":
            case "/index.html":
            case "/join":
                return "public/index.html";
            case "/app.js":
                return "public/app.js";
            case "/styles.css":
                return "public/styles.css";
            case "/console.html":
                return "console.html";
            default:
                return null;
        }
    }

    private static String mimeFor(String asset) {
        if (asset.endsWith(".html")) return "text/html; charset=utf-8";
        if (asset.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (asset.endsWith(".css")) return "text/css; charset=utf-8";
        return "application/octet-stream";
    }

    private byte[] readAsset(String name) throws IOException {
        InputStream in = assetSource.open(name);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return bos.toByteArray();
    }

    private static byte[] readHead(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int state = 0;
        while (bos.size() < 16384) {
            int b = in.read();
            if (b < 0) return null;
            bos.write(b);
            if (state == 0 && b == '\r') state = 1;
            else if (state == 1 && b == '\n') state = 2;
            else if (state == 2 && b == '\r') state = 3;
            else if (state == 3 && b == '\n') return bos.toByteArray();
            else state = (b == '\r') ? 1 : 0;
        }
        return null;
    }

    private static String queryParam(String query, String key) {
        if (query == null || query.isEmpty()) return null;
        for (String pair : query.split("&")) {
            int i = pair.indexOf('=');
            String k = i >= 0 ? pair.substring(0, i) : pair;
            if (!k.equals(key)) continue;
            String v = i >= 0 ? pair.substring(i + 1) : "";
            try {
                return java.net.URLDecoder.decode(v, "UTF-8");
            } catch (Exception e) {
                return v;
            }
        }
        return null;
    }

    private static void writeText(OutputStream out, int code, String type, String body) throws IOException {
        writeBytes(out, code, type, body.getBytes(StandardCharsets.UTF_8), false);
    }

    private static void writeText(OutputStream out, int code, String type, String body, boolean headOnly) throws IOException {
        writeBytes(out, code, type, body.getBytes(StandardCharsets.UTF_8), headOnly);
    }

    private static void writeBytes(OutputStream out, int code, String type, byte[] body, boolean headOnly) throws IOException {
        String head = "HTTP/1.1 " + code + " " + statusText(code) + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: no-store\r\n"
                + "Connection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.UTF_8));
        if (!headOnly) out.write(body);
        out.flush();
    }

    private static String base64(byte[] data) {
        final char[] table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".toCharArray();
        StringBuilder sb = new StringBuilder(((data.length + 2) / 3) * 4);
        int i = 0;
        while (i + 2 < data.length) {
            int n = ((data[i] & 0xFF) << 16) | ((data[i + 1] & 0xFF) << 8) | (data[i + 2] & 0xFF);
            sb.append(table[(n >> 18) & 63]).append(table[(n >> 12) & 63])
              .append(table[(n >> 6) & 63]).append(table[n & 63]);
            i += 3;
        }
        int rest = data.length - i;
        if (rest == 1) {
            int n = (data[i] & 0xFF) << 16;
            sb.append(table[(n >> 18) & 63]).append(table[(n >> 12) & 63]).append("==");
        } else if (rest == 2) {
            int n = ((data[i] & 0xFF) << 16) | ((data[i + 1] & 0xFF) << 8);
            sb.append(table[(n >> 18) & 63]).append(table[(n >> 12) & 63])
              .append(table[(n >> 6) & 63]).append('=');
        }
        return sb.toString();
    }

    private static String statusText(int code) {
        if (code == 200) return "OK";
        if (code == 400) return "Bad Request";
        if (code == 404) return "Not Found";
        if (code == 405) return "Method Not Allowed";
        if (code == 500) return "Internal Server Error";
        return "OK";
    }

    private static byte[] renderQrPng(String text) {
        try {
            Map<EncodeHintType, Object> hints = new HashMap<>();
            hints.put(EncodeHintType.CHARACTER_SET, "UTF-8");
            hints.put(EncodeHintType.MARGIN, 3);
            hints.put(EncodeHintType.ERROR_CORRECTION, ErrorCorrectionLevel.M);
            int size = 480;
            com.google.zxing.common.BitMatrix m =
                    new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, hints);
            int w = m.getWidth();
            int h = m.getHeight();
            int[] pixels = new int[w * h];
            for (int y = 0; y < h; y++) {
                for (int x = 0; x < w; x++) {
                    pixels[y * w + x] = m.get(x, y) ? 0xFF000000 : 0xFFFFFFFF;
                }
            }
            Bitmap bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            bmp.setPixels(pixels, 0, w, 0, 0, w, h);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 100, bos);
            bmp.recycle();
            return bos.toByteArray();
        } catch (Throwable t) {
            return null;
        }
    }

    // ---------------- 局域网地址 ----------------

    @Override
    public List<String[]> candidates() {
        List<String[]> out = new ArrayList<>();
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
                    out.add(new String[]{name, ip});
                }
            }
        } catch (Exception ignored) { }
        Collections.sort(out, new Comparator<String[]>() {
            @Override
            public int compare(String[] a, String[] b) {
                int sa = score(a[0], a[1]);
                int sb = score(b[0], b[1]);
                if (sa != sb) return sa - sb;
                return a[0].compareTo(b[0]);
            }
        });
        return out;
    }

    private static int score(String name, String ip) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("pdp")) return 8;
        if (n.startsWith("ap") || n.contains("wlan") || n.contains("wifi") || n.contains("swlan") || n.contains("softap")) return 0;
        if (ip.startsWith("192.168.")) return 1;
        if (ip.startsWith("172.16.") || ip.startsWith("172.17.") || ip.startsWith("172.18.")
                || ip.startsWith("172.19.") || ip.startsWith("172.2") || ip.startsWith("172.30.") || ip.startsWith("172.31.")) return 2;
        if (ip.startsWith("10.")) return 3;
        if (ip.startsWith("169.254.")) return 9;
        return 5;
    }
}
