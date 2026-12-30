package org.vuegodot.race.webview;

import android.app.Activity;
import android.os.Bundle;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;

/** The smallest app around the WebView of the system. The page comes out of the APK, as in Capacitor. */
public final class MainActivity extends Activity {
  @Override
  protected void onCreate(Bundle state) {
    super.onCreate(state);
    // The whole screen, as Godot has it.
    WindowManager.LayoutParams layout = getWindow().getAttributes();
    layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
    getWindow().setAttributes(layout);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    WebView view = new WebView(this);
    view.getSettings().setJavaScriptEnabled(true);
    view.setOverScrollMode(WebView.OVER_SCROLL_NEVER);
    view.setWebViewClient(new WebViewClient() {
      @Override
      public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        String path = request.getUrl().getPath();
        if (path == null || path.startsWith("/api/")) return null;
        String name = path.equals("/") ? "index.html" : path.substring(1);
        String type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "font/woff2";
        try {
          return new WebResourceResponse(type, type.startsWith("text") ? "utf-8" : null, getAssets().open(name));
        } catch (IOException error) {
          return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, null);
        }
      }
    });
    setContentView(view);
    if (android.os.Build.VERSION.SDK_INT >= 30) {
      WindowInsetsController bars = getWindow().getInsetsController();
      if (bars != null) {
        bars.hide(WindowInsets.Type.systemBars());
        bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
      }
    }
    view.requestFocus();
    String url = getIntent().getStringExtra("url");
    view.loadUrl(url != null ? url : "http://127.0.0.1/");
  }
}
