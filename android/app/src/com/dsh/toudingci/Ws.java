package com.dsh.toudingci;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;

/** 一个 WebSocket 连接：极简 RFC6455 实现，够这个游戏用。 */
public class Ws {
    public final Socket socket;
    private final InputStream in;
    private final OutputStream out;
    private final Hub hub;

    public volatile String roomCode;
    public volatile String playerId;
    public volatile boolean isHost;
    public volatile boolean closed;

    public Ws(Socket socket, InputStream in, OutputStream out, Hub hub) {
        this.socket = socket;
        this.in = in;
        this.out = out;
        this.hub = hub;
    }

    public void send(String text) {
        if (closed) return;
        try {
            writeFrame(0x1, text.getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            closeQuietly();
        }
    }

    public void close(int code, String reason) {
        if (closed) return;
        try {
            byte[] r = reason == null ? new byte[0] : reason.getBytes(StandardCharsets.UTF_8);
            byte[] payload = new byte[2 + r.length];
            payload[0] = (byte) ((code >> 8) & 0xFF);
            payload[1] = (byte) (code & 0xFF);
            System.arraycopy(r, 0, payload, 2, r.length);
            writeFrame(0x8, payload);
        } catch (IOException ignored) {
        }
        closeQuietly();
    }

    private synchronized void writeFrame(int opcode, byte[] payload) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        buf.write(0x80 | opcode);
        int len = payload.length;
        if (len < 126) {
            buf.write(len);
        } else if (len <= 0xFFFF) {
            buf.write(126);
            buf.write((len >> 8) & 0xFF);
            buf.write(len & 0xFF);
        } else {
            buf.write(127);
            for (int i = 7; i >= 0; i--) buf.write((int) ((((long) len) >> (8 * i)) & 0xFF));
        }
        out.write(buf.toByteArray());
        out.write(payload);
        out.flush();
    }

    private void closeQuietly() {
        closed = true;
        try { socket.close(); } catch (IOException ignored) { }
        hub.onSocketClosed(this);
    }

    /** 读循环，阻塞在连接上；连接结束时退出。 */
    public void readLoop() {
        try {
            while (!closed) {
                int b0 = in.read();
                if (b0 < 0) break;
                int b1 = readByte();
                boolean fin = (b0 & 0x80) != 0;
                int opcode = b0 & 0x0F;
                boolean masked = (b1 & 0x80) != 0;
                long len = b1 & 0x7F;
                if (len == 126) {
                    len = (readByte() << 8) | readByte();
                } else if (len == 127) {
                    len = 0;
                    for (int i = 0; i < 8; i++) len = (len << 8) | readByte();
                }
                if (len > 64 * 1024) {
                    close(1009, "too big");
                    break;
                }
                byte[] maskKey = new byte[4];
                if (masked) readFully(maskKey, 4);
                byte[] payload = new byte[(int) len];
                readFully(payload, (int) len);
                if (masked) {
                    for (int i = 0; i < payload.length; i++) payload[i] ^= maskKey[i % 4];
                }

                if (opcode == 0x8) {
                    close(1000, "");
                    break;
                } else if (opcode == 0x9) {
                    writeFrame(0xA, payload);
                } else if (opcode == 0xA) {
                    // pong，忽略
                } else if (opcode == 0x1 || opcode == 0x0) {
                    if (!fin) continue; // 本游戏不收分片消息
                    hub.onMessage(this, new String(payload, StandardCharsets.UTF_8));
                }
            }
        } catch (EOFException ignored) {
        } catch (IOException ignored) {
        } finally {
            closeQuietly();
        }
    }

    private int readByte() throws IOException {
        int b = in.read();
        if (b < 0) throw new EOFException();
        return b;
    }

    private void readFully(byte[] buf, int len) throws IOException {
        int off = 0;
        while (off < len) {
            int n = in.read(buf, off, len - off);
            if (n < 0) throw new EOFException();
            off += n;
        }
    }
}
