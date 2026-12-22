package com.dsh.toudingci;

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Log;

import java.io.OutputStream;
import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** 把启动过程和崩溃写到 下载/头顶词日志.txt，方便排查。 */
public class Diag {

    private static final String TAG = "toudingci";
    private static final String FILE_NAME = "头顶词日志.txt";
    private static Uri uri;

    public static void log(Context ctx, String message) {
        Log.i(TAG, message);
        write(ctx, message);
    }

    public static void error(Context ctx, String message, Throwable t) {
        StringBuilder sb = new StringBuilder(message);
        if (t != null) {
            StringWriter sw = new StringWriter();
            t.printStackTrace(new PrintWriter(sw));
            sb.append('\n').append(sw.toString());
        }
        Log.e(TAG, sb.toString());
        write(ctx, sb.toString());
    }

    private static synchronized void write(Context ctx, String message) {
        if (ctx == null) return;
        if (Build.VERSION.SDK_INT < 29) return;
        try {
            Context app = ctx.getApplicationContext();
            String stamp = new SimpleDateFormat("MM-dd HH:mm:ss", Locale.US).format(new Date());
            byte[] data = (stamp + "  " + message + "\n\n").getBytes("UTF-8");

            if (uri == null) {
                try {
                    android.database.Cursor c = app.getContentResolver().query(
                            MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                            new String[]{MediaStore.MediaColumns._ID},
                            MediaStore.MediaColumns.DISPLAY_NAME + "=?",
                            new String[]{FILE_NAME}, null);
                    if (c != null) {
                        if (c.moveToFirst()) {
                            uri = android.content.ContentUris.withAppendedId(
                                    MediaStore.Downloads.EXTERNAL_CONTENT_URI, c.getLong(0));
                        }
                        c.close();
                    }
                } catch (Throwable ignored) { }
            }
            if (uri == null) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, FILE_NAME);
                v.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                uri = app.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            }
            if (uri == null) return;
            OutputStream os = null;
            try {
                os = app.getContentResolver().openOutputStream(uri, "wa");
                if (os == null) os = app.getContentResolver().openOutputStream(uri, "w");
            } catch (Throwable first) {
                uri = null;
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, FILE_NAME);
                v.put(MediaStore.MediaColumns.MIME_TYPE, "text/plain");
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                uri = app.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (uri == null) return;
                os = app.getContentResolver().openOutputStream(uri, "w");
            }
            if (os != null) {
                os.write(data);
                os.close();
            }
        } catch (Throwable ignored) {
            // 写日志失败不能再影响主流程
        }
    }
}
