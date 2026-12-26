export function ensureVoiceStyle() {
  if (!document.getElementById('va-style')) {
    const css = document.createElement('link');
    css.id = 'va-style'; css.rel = 'stylesheet'; css.href = new URL('./voice-assistant.css', import.meta.url);
    document.head.append(css);
  }
}

export const wave = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 10v4m4-9v14m5-17v20m5-15v10m4-7v4"/></svg>';
