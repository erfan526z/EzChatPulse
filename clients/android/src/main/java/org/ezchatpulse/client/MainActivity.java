package org.ezchatpulse.client;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.google.androidbrowserhelper.trusted.LauncherActivity;

/** The browser owns credentials, file pickers, Web Push and the verified HTTPS UI. */
public final class MainActivity extends LauncherActivity {
    @Override protected void onCreate(Bundle saved) {
        // An explicitly addressed intent can bypass manifest filters. Rebuild it
        // without extras, file grants or caller-chosen schemes, paths or hosts.
        Intent incoming = getIntent();
        Intent clean = new Intent(Intent.ACTION_MAIN);
        clean.setFlags(incoming.getFlags() & Intent.FLAG_ACTIVITY_NEW_TASK);
        String origin = getString(R.string.origin);
        String link = incoming.getDataString();
        if (Intent.ACTION_VIEW.equals(incoming.getAction()) && link != null && link.startsWith(origin)) {
            String suffix = link.substring(origin.length());
            if (suffix.matches("/?\\?open=[1-9][0-9]{0,15}")) {
                clean.setAction(Intent.ACTION_VIEW);
                clean.setData(Uri.parse(origin + "/" + suffix.substring(suffix.indexOf('?')) + "&client=android-v1"));
            }
        }
        setIntent(clean);
        super.onCreate(saved);
    }
}
