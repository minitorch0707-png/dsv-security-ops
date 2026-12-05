package com.dsv.securityops;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.pdf.PdfDocument;
import android.text.Html;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.util.regex.Pattern;

final class ReportPdf {
    private static final int WIDTH = 612, HEIGHT = 792, MARGIN = 36;
    private static final Pattern QR = Pattern.compile("data:image/png;base64,([A-Za-z0-9+/=]+)");

    static byte[] render(String html) throws Exception {
        String body = html.replaceAll("(?is)^.*?<body[^>]*>", "")
            .replaceAll("(?is)<style[^>]*>.*?</style>", "")
            .replaceAll("(?is)<script[^>]*>.*?</script>", "")
            .replaceAll("(?i)</t[dh]>", "  ")
            .replaceAll("(?i)</(?:tr|section|header|footer)>", "<br>");
        TextPaint textPaint = new TextPaint(Paint.ANTI_ALIAS_FLAG);
        textPaint.setTextSize(10);
        textPaint.setColor(Color.rgb(19, 29, 44));
        var text = Html.fromHtml(body, Html.FROM_HTML_MODE_COMPACT);
        var layout = StaticLayout.Builder.obtain(text, 0, text.length(), textPaint, WIDTH - MARGIN * 2)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL).setIncludePad(false).build();
        Bitmap qr = null;
        var match = QR.matcher(body);
        if (match.find()) {
            byte[] image = Base64.decode(match.group(1), Base64.DEFAULT);
            qr = BitmapFactory.decodeByteArray(image, 0, image.length);
        }
        PdfDocument doc = new PdfDocument();
        try (ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            int startLine = 0;
            int pageNumber = 1;
            do {
                var page = doc.startPage(new PdfDocument.PageInfo.Builder(WIDTH, HEIGHT, pageNumber).create());
                var canvas = page.getCanvas();
                int top = MARGIN;
                Paint head = new Paint(Paint.ANTI_ALIAS_FLAG);
                head.setColor(0xff0b2967);
                head.setTextSize(16);
                canvas.drawText("DSV Security Operations", MARGIN, top + 15, head);
                top += 28;
                if (qr != null && pageNumber == 1) {
                    canvas.drawBitmap(qr, null, new Rect(MARGIN, top, MARGIN + 190, top + 190), null);
                    top += 198;
                }
                int offset = layout.getLineTop(startLine);
                int end = startLine;
                while (end < layout.getLineCount() && layout.getLineBottom(end) - offset <= HEIGHT - top - MARGIN) end++;
                if (end == startLine) end++;
                canvas.save();
                canvas.clipRect(MARGIN, top, WIDTH - MARGIN, top + Math.min(HEIGHT - top - MARGIN, layout.getLineTop(end) - offset));
                canvas.translate(MARGIN, top - offset);
                layout.draw(canvas);
                canvas.restore();
                doc.finishPage(page);
                startLine = end;
                pageNumber++;
            } while (startLine < layout.getLineCount());
            doc.writeTo(bytes);
            return bytes.toByteArray();
        } finally { doc.close(); if (qr != null) qr.recycle(); }
    }
}
