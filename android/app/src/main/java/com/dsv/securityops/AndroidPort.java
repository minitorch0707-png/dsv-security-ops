package com.dsv.securityops;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.os.Process;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.webkit.WebViewAssetLoader;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

final class AndroidPort {
    static final String ORIGIN = "https://appassets.androidplatform.net";
    static final int JOB_ID = 982041;
    interface Reply { void send(Object value, Exception error); }
    interface Host {
        void action(String operation, JSONArray args, Reply reply) throws Exception;
        void finished(boolean ok);
    }

    private final Context context;
    private final WebView view;
    private final Host host;
    private final DeviceKey key;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private volatile boolean destroyed;
    private final ExecutorService network = Executors.newCachedThreadPool();
    private final HashMap<Integer, SQLiteDatabase> databases = new HashMap<>();
    private int nextDatabase = 0;

    AndroidPort(Context context, WebView view, Host host, boolean background) {
        this.context = context;
        this.view = view;
        this.host = host;
        this.key = new DeviceKey(context);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(context)).build();
        var settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        view.addJavascriptInterface(this, "DsvNative");
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !isLocal(req.getUrl());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                WebResourceResponse hit = isLocal(req.getUrl()) ? loader.shouldInterceptRequest(req.getUrl()) : null;
                return hit != null ? hit : new WebResourceResponse("text/plain", "UTF-8", 404, "Blocked", null, new ByteArrayInputStream(new byte[0]));
            }
        });
        view.loadUrl(ORIGIN + "/assets/web/index.html" + (background ? "?background" : ""));
    }

    private static boolean isLocal(Uri u) {
        return "https".equals(u.getScheme()) && "appassets.androidplatform.net".equals(u.getHost()) && u.getPath() != null && u.getPath().startsWith("/assets/web/");
    }

    @JavascriptInterface public String root() { return context.getFilesDir().getAbsolutePath(); }
    @JavascriptInterface public int pid() { return Process.myPid(); }

    private File file(String name) throws Exception {
        File target = new File(name).getCanonicalFile();
        String root = context.getFilesDir().getCanonicalPath();
        if (!target.getPath().equals(root) && !target.getPath().startsWith(root + File.separator)) {
            throw new SecurityException("The file is outside the app's storage.");
        }
        return target;
    }

    private static byte[] bytes(String content) { return Base64.decode(content, Base64.DEFAULT); }
    static String encode(byte[] data) { return Base64.encodeToString(data, Base64.NO_WRAP); }

    private static JSONObject result(Object value, Exception error) {
        JSONObject json = new JSONObject();
        try {
            if (error == null) json.put("value", value == null ? JSONObject.NULL : value);
            else json.put("error", error.getMessage() == null ? "Android operation failed." : error.getMessage());
        } catch (Exception ignored) { }
        return json;
    }

    @JavascriptInterface public String sync(String input) {
        try {
            JSONObject req = new JSONObject(input);
            return result(call(req.getString("op"), req.getJSONArray("args")), null).toString();
        } catch (Exception e) { return result(null, e).toString(); }
    }

    @JavascriptInterface public void async(String input) {
        try {
            JSONObject req = new JSONObject(input);
            int id = req.getInt("id");
            String op = req.getString("op");
            JSONArray args = req.getJSONArray("args");
            Reply reply = (value, error) -> main.post(() -> {
                if (!destroyed) view.evaluateJavascript("window.dsvNativeReply(" + id + "," + result(value, error) + ")", null);
            });
            if ("fetch".equals(op)) network.execute(() -> {
                try { reply.send(fetch(args), null); }
                catch (Exception e) { reply.send(null, e); }
            });
            else main.post(() -> {
                try { host.action(op, args, reply); }
                catch (Exception e) { reply.send(null, e); }
            });
        } catch (Exception ignored) { }
    }

    private Object call(String op, JSONArray args) throws Exception {
        switch (op) {
            case "dbOpen": {
                File db = file(args.getString(0));
                Files.createDirectories(db.getParentFile().toPath());
                SQLiteDatabase open = SQLiteDatabase.openOrCreateDatabase(db, null);
                int id = ++nextDatabase;
                databases.put(id, open);
                return id;
            }
            case "dbClose": {
                SQLiteDatabase db = databases.remove(args.getInt(0));
                if (db != null) db.close();
                return null;
            }
            case "dbExec": {
                SQLiteDatabase db = databases.get(args.getInt(0));
                // Shared desktop migrations contain statements, line comments, and no triggers.
                for (String statement : args.getString(1).replaceAll("(?m)--[^\\r\\n]*", "").split(";")) {
                    String sql = statement.trim();
                    if (sql.isEmpty()) continue;
                    if (sql.equals("BEGIN IMMEDIATE")) db.beginTransactionNonExclusive();
                    else if (sql.equals("COMMIT")) { db.setTransactionSuccessful(); db.endTransaction(); }
                    else if (sql.equals("ROLLBACK")) db.endTransaction();
                    else if (sql.equals("PRAGMA journal_mode = WAL")) db.enableWriteAheadLogging();
                    else if (sql.equals("PRAGMA foreign_keys = ON")) db.setForeignKeyConstraintsEnabled(true);
                    else if (sql.equals("PRAGMA busy_timeout = 5000")) {
                        try (Cursor cursor = db.rawQuery(sql, null)) { cursor.moveToFirst(); }
                    } else db.execSQL(sql);
                }
                return null;
            }
            case "dbQuery": return query(args);
            case "mkdir": Files.createDirectories(file(args.getString(0)).toPath()); return null;
            case "read": return encode(Files.readAllBytes(file(args.getString(0)).toPath()));
            case "write": Files.write(file(args.getString(0)).toPath(), bytes(args.getString(1))); return null;
            case "append": Files.write(file(args.getString(0)).toPath(), bytes(args.getString(1)), StandardOpenOption.CREATE, StandardOpenOption.APPEND); return null;
            case "copy": Files.copy(file(args.getString(0)).toPath(), file(args.getString(1)).toPath(), StandardCopyOption.REPLACE_EXISTING); return null;
            case "exists": return file(args.getString(0)).exists();
            case "remove": remove(file(args.getString(0)), args.getBoolean(1), args.getBoolean(2)); return null;
            case "sha256": return encode(MessageDigest.getInstance("SHA-256").digest(bytes(args.getString(0))));
            case "getToken": return key.get();
            case "setToken": key.set(args.isNull(0) ? null : args.getString(0)); return null;
            case "canStoreSecrets": return key.available();
            case "scheduleStatus": return scheduleStatus();
            case "scheduleEnable": {
                JobScheduler scheduler = context.getSystemService(JobScheduler.class);
                if (args.getBoolean(0)) {
                    JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(context, SyncJob.class))
                        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).setPeriodic(15 * 60_000L).build();
                    if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) throw new IllegalStateException("Android could not schedule background checks.");
                } else scheduler.cancel(JOB_ID);
                return scheduleStatus();
            }
            case "finished": main.post(() -> host.finished(args.optBoolean(0))); return null;
            default: throw new IllegalArgumentException("Unknown platform operation.");
        }
    }

    private static void remove(File file, boolean recursive, boolean force) throws Exception {
        if (recursive && file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) for (File child : children) remove(child, true, force);
        }
        if (force) Files.deleteIfExists(file.toPath());
        else Files.delete(file.toPath());
    }

    private JSONObject scheduleStatus() throws Exception {
        boolean enabled = context.getSystemService(JobScheduler.class).getPendingJob(JOB_ID) != null;
        return new JSONObject().put("supported", true).put("installed", enabled)
            .put("detail", enabled ? "Android background checks are enabled. The interval is at least 15 minutes and Android may delay checks." : "Android background checks are disabled.");
    }

    private Object query(JSONArray args) throws Exception {
        SQLiteDatabase db = databases.get(args.getInt(0));
        String method = args.getString(1), sql = args.getString(2);
        JSONArray bindings = args.getJSONArray(3);
        if (method.equals("run")) {
            try (var statement = db.compileStatement(sql)) {
                bind(statement, bindings);
                int changed = statement.executeUpdateDelete();
                try (Cursor cursor = db.rawQuery("SELECT last_insert_rowid()", null)) {
                    cursor.moveToFirst();
                    return new JSONObject().put("changes", changed).put("lastInsertRowid", cursor.getLong(0));
                }
            }
        }
        try (Cursor cursor = db.rawQueryWithFactory((database, driver, table, query) -> {
            bind(query, bindings);
            return new android.database.sqlite.SQLiteCursor(driver, table, query);
        }, sql, null, null)) {
            JSONArray rows = new JSONArray();
            while (cursor.moveToNext()) {
                JSONObject row = new JSONObject();
                for (int i = 0; i < cursor.getColumnCount(); i++) {
                    Object value = switch (cursor.getType(i)) {
                        case Cursor.FIELD_TYPE_NULL -> JSONObject.NULL;
                        case Cursor.FIELD_TYPE_INTEGER -> cursor.getLong(i);
                        case Cursor.FIELD_TYPE_FLOAT -> cursor.getDouble(i);
                        default -> cursor.getString(i);
                    };
                    row.put(cursor.getColumnName(i), value);
                }
                if (method.equals("get")) return row;
                rows.put(row);
            }
            return method.equals("get") ? null : rows;
        }
    }

    private static void bind(android.database.sqlite.SQLiteProgram statement, JSONArray bindings) {
        for (int i = 0; i < bindings.length(); i++) {
            Object value = bindings.opt(i);
            if (value == null || value == JSONObject.NULL) statement.bindNull(i + 1);
            else if (value instanceof Float || value instanceof Double) statement.bindDouble(i + 1, ((Number) value).doubleValue());
            else if (value instanceof Number) statement.bindLong(i + 1, ((Number) value).longValue());
            else if (value instanceof Boolean) statement.bindLong(i + 1, (Boolean) value ? 1 : 0);
            else statement.bindString(i + 1, String.valueOf(value));
        }
    }

    private static JSONObject fetch(JSONArray args) throws Exception {
        URL url = new URL(args.getString(0));
        boolean loopback = ("localhost".equals(url.getHost()) || "127.0.0.1".equals(url.getHost())) && url.getPort() == 11434;
        if (!"https".equals(url.getProtocol()) && !("http".equals(url.getProtocol()) && loopback))
            throw new SecurityException("The form must use HTTPS. Local AI may use the device's loopback address.");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod(args.getString(1));
        conn.setConnectTimeout(loopback ? 1500 : 8000);
        conn.setReadTimeout(loopback ? 90_000 : 20_000);
        JSONObject headers = args.getJSONObject(2);
        for (Iterator<String> it = headers.keys(); it.hasNext();) {
            String name = it.next();
            conn.setRequestProperty(name, headers.getString(name));
        }
        try {
            if (!args.isNull(3)) {
                conn.setDoOutput(true);
                try (var out = conn.getOutputStream()) { out.write(args.getString(3).getBytes(StandardCharsets.UTF_8)); }
            }
            int status = conn.getResponseCode();
            try (InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                ByteArrayOutputStream body = new ByteArrayOutputStream();
                if (in != null) {
                    byte[] chunk = new byte[8192];
                    for (int length; (length = in.read(chunk)) != -1;) {
                        if (body.size() + length > 10 * 1024 * 1024) throw new IllegalStateException("Response too large.");
                        body.write(chunk, 0, length);
                    }
                }
                return new JSONObject().put("status", status).put("text", body.toString("UTF-8"));
            }
        } finally { conn.disconnect(); }
    }

    void destroy() {
        destroyed = true;
        network.shutdownNow();
        view.removeJavascriptInterface("DsvNative");
        if (view.getParent() instanceof android.view.ViewGroup parent) parent.removeView(view);
        view.destroy();
        for (SQLiteDatabase db : databases.values()) db.close();
        databases.clear();
    }
}
