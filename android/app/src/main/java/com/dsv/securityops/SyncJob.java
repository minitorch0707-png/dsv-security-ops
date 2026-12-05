package com.dsv.securityops;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import org.json.JSONArray;

public final class SyncJob extends JobService implements AndroidPort.Host {
    private AndroidPort port;
    private JobParameters active;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable timeout = () -> finished(false);

    @Override public boolean onStartJob(JobParameters job) {
        if (MainActivity.visible) return false; // The foreground window checks every minute.
        active = job;
        port = new AndroidPort(this, new WebView(this), this, true);
        handler.postDelayed(timeout, 180_000);
        return true;
    }

    @Override public boolean onStopJob(JobParameters job) {
        clear();
        return true;
    }

    private void clear() {
        handler.removeCallbacks(timeout);
        if (port != null) port.destroy();
        port = null;
        active = null;
    }

    @Override public void finished(boolean ok) {
        JobParameters job = active;
        clear();
        if (job != null) jobFinished(job, !ok);
    }

    @Override public void action(String operation, JSONArray args, AndroidPort.Reply reply) throws Exception {
        if (operation.equals("pdf")) reply.send(AndroidPort.encode(ReportPdf.render(args.getString(0))), null);
        else throw new IllegalStateException("This action needs an open app window.");
    }
}
