package com.dsv.securityops;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.webkit.WebView;
import androidx.core.content.FileProvider;
import org.json.JSONArray;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

public final class MainActivity extends Activity implements AndroidPort.Host {
    static volatile boolean visible;
    private AndroidPort port;
    private AndroidPort.Reply documentReply;
    private byte[] pendingFile;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        WebView web = new WebView(this);
        var wrapper = new android.widget.FrameLayout(this);
        wrapper.setOnApplyWindowInsetsListener((v, insets) -> {
            var system = insets.getInsets(android.view.WindowInsets.Type.systemBars());
            v.setPadding(system.left, system.top, system.right, system.bottom);
            return insets;
        });
        wrapper.addView(web);
        setContentView(wrapper);
        port = new AndroidPort(this, web, this, false);
    }

    @Override protected void onStart() { super.onStart(); visible = true; }
    @Override protected void onStop() { visible = false; super.onStop(); }
    @Override protected void onDestroy() { if (port != null) port.destroy(); super.onDestroy(); }

    @Override public void action(String op, JSONArray args, AndroidPort.Reply reply) throws Exception {
        switch (op) {
            case "pdf" -> reply.send(AndroidPort.encode(ReportPdf.render(args.getString(0))), null);
            case "copyText" -> {
                getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("DSV link", args.getString(0)));
                reply.send(null, null);
            }
            case "openExternal" -> {
                Uri link = Uri.parse(args.getString(0));
                if (!"https".equals(link.getScheme())) throw new SecurityException("Only HTTPS links may open externally.");
                startActivity(new Intent(Intent.ACTION_VIEW, link));
                reply.send(null, null);
            }
            case "saveFile", "pickFile" -> {
                if (documentReply != null) throw new IllegalStateException("Finish the current file selection first.");
                boolean save = op.equals("saveFile");
                Intent intent = new Intent(save ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(save ? mime(args.getString(0)) : "*/*");
                if (save) {
                    intent.putExtra(Intent.EXTRA_TITLE, args.getString(0));
                    pendingFile = android.util.Base64.decode(args.getString(1), android.util.Base64.DEFAULT);
                }
                documentReply = reply;
                try { startActivityForResult(intent, save ? 1 : 2); }
                catch (Exception e) { documentReply = null; pendingFile = null; throw e; }
            }
            case "openPath" -> {
                File folder = new File(args.getString(0)).getCanonicalFile();
                if (!folder.getPath().startsWith(getFilesDir().getCanonicalPath() + File.separator))
                    throw new SecurityException("This folder is outside the archive.");
                File[] files = folder.listFiles(f -> f.isFile());
                if (files == null || files.length == 0) throw new IOException("There are no saved files in this folder yet.");
                java.util.Arrays.sort(files, java.util.Comparator.comparingLong(File::lastModified).reversed());
                String[] names = java.util.Arrays.stream(files).map(File::getName).toArray(String[]::new);
                new android.app.AlertDialog.Builder(this).setTitle("Saved files").setItems(names, (dialog, pos) -> {
                    Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", files[pos]);
                    Intent share = new Intent(Intent.ACTION_SEND).setType(mime(files[pos].getName()))
                        .putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(share, "Share " + files[pos].getName()));
                }).setNegativeButton("Close", null).show();
                reply.send(null, null);
            }
            default -> throw new IllegalArgumentException("This action is unavailable on Android.");
        }
    }

    private static String mime(String name) {
        if (name.endsWith(".pdf")) return "application/pdf";
        if (name.endsWith(".csv")) return "text/csv";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".html")) return "text/html";
        return "application/octet-stream";
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        AndroidPort.Reply reply = documentReply;
        byte[] bytes = pendingFile;
        documentReply = null;
        pendingFile = null;
        if (reply == null) return;
        if (result != RESULT_OK || data == null || data.getData() == null) { reply.send(null, null); return; }
        Uri uri = data.getData();
        try {
            if (request == 1) {
                try (var out = getContentResolver().openOutputStream(uri)) { out.write(bytes); }
                reply.send(displayName(uri, "saved file"), null);
            } else {
                File directory = new File(getFilesDir(), "incoming");
                Files.createDirectories(directory.toPath());
                File file = new File(directory, displayName(uri, "responses.xlsx").replaceAll("[^a-zA-Z0-9_.-]", "_"));
                if (file.getName().equals(".") || file.getName().equals("..")) throw new IOException("Invalid file name.");
                try (var in = getContentResolver().openInputStream(uri)) { Files.copy(in, file.toPath(), StandardCopyOption.REPLACE_EXISTING); }
                reply.send(file.getAbsolutePath(), null);
            }
        } catch (Exception e) { reply.send(null, e); }
    }

    private String displayName(Uri uri, String fallback) {
        try (var cur = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            return cur != null && cur.moveToFirst() ? cur.getString(0) : fallback;
        }
    }

    @Override public void finished(boolean ok) { }
}
