// Import drafts live in this tab. Completed rows retain only their display
// fields and vault IDs, so they don't keep File objects or object URLs alive.
function importBlocker(item) {
  if (!String(item.title || '').trim()) return 'Add a title';
  if (!hasLyrics(item)) return 'Add lyrics';
  if (item.aiStatus === 'generating') return 'Waiting for metadata';
  return '';
}

function importSummary(drafts, saved) {
  var s = { ready:0, blocked:0, failed:0, retryable:0, saved:saved.length, bytes:0, sent:0, percent:0 };
  saved.forEach(function(row) { s.bytes += row.size; s.sent += row.size; });
  drafts.forEach(function(item) {
    var size = item.file.size;
    s.bytes += size;
    if (item.uploadedURL) s.sent += size;
    else if (item.status === 'uploading') s.sent += size * Math.max(0,Math.min(100,Number(item.progress) || 0)) / 100;
    var blocked = importBlocker(item);
    if (item.status === 'error') {
      s.failed++;
      if (!blocked) s.retryable++;
    } else if (item.status === 'pending' && !blocked) s.ready++;
    if (blocked) s.blocked++;
  });
  // Request bytes can finish before the host confirms the upload.
  if (s.bytes) s.percent = drafts.length ? Math.min(99, Math.floor(100 * s.sent / s.bytes)) : 100;
  return s;
}

function importFailure(status) {
  if (status === 401 || status === 403) return 'Upload denied. Check the upload preset before retrying.';
  if (status === 413) return 'File too large for the host. Choose a smaller recording.';
  if (status === 400 || status === 415 || status === 422) return 'Host rejected this file. Check its format and upload settings.';
  if (status === 429) return 'Upload limit reached. Wait a moment before retrying.';
  if (status >= 500) return 'Upload service unavailable. Try again shortly.';
  return status ? 'Upload failed (HTTP ' + status + '). Try again.' : 'Network error. Check your connection and retry.';
}
