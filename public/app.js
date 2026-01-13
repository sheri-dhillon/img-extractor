const fetchBtn = document.getElementById('fetchBtn');
const urlInput = document.getElementById('urlInput');
const gallery = document.getElementById('gallery');
const progressWrapper = document.getElementById('progressWrapper');
const progressFill = document.getElementById('progressFill');
const progressText = document.getElementById('progressText');
const retryBtn = document.getElementById('retryBtn');
const editBtn = document.getElementById('editBtn');
const detailsToggle = document.getElementById('detailsToggle');
const detailsPre = document.getElementById('detailsPre');

let lastUrl = null;
let imagesList = [];
let currentIndex = -1;
let lastFocusedElement = null;
let lastProgressInterval = null;
let lastErrorDetails = null;
let extractTimerId = null;
let extractStart = null;
const originalFetchText = fetchBtn.textContent;
let selectAllActive = false;

function updateSelectedCount() {
  const selected = document.querySelectorAll('.img-checkbox:checked').length;
  const totalShown = document.querySelectorAll('.img-checkbox').length;
  const selEl = document.getElementById('selectedCount'); if (selEl) selEl.textContent = `${selected} selected`;
  const showEl = document.getElementById('showingCount'); if (showEl) showEl.textContent = totalShown;
  const totEl = document.getElementById('totalCount'); if (totEl) totEl.textContent = imagesList.length;
}

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '';
  const sizes = ['B','KB','MB','GB','TB'];
  if (bytes === 0) return '0 B';
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i ? 1 : 0) + ' ' + sizes[i];
}

function getFileTypeLabel(item, srcUrl) {
  if (item && item.contentType) {
    const ct = item.contentType.split('/').pop();
    if (ct === 'jpeg') return 'JPG';
    return ct ? ct.toUpperCase() : '';
  }
  try {
    const p = new URL(srcUrl).pathname;
    const m = p.match(/\.([a-z0-9]{2,5})(?:$|\?)/i);
    if (m && m[1]) return m[1].toUpperCase();
  } catch(e) {}
  return '';
}

// Modal elements
// Sorting logic for gallery
const sortSelect = document.getElementById('sortSelect');

function sortImagesList() {
  if (!sortSelect) return;
  const value = sortSelect.value;
  if (value === 'default') return;
  imagesList.sort((a, b) => {
    if (value === 'size-desc') {
      return (b.size || 0) - (a.size || 0);
    } else if (value === 'size-asc') {
      return (a.size || 0) - (b.size || 0);
    } else if (value === 'res-desc') {
      const resA = (a.width || 0) * (a.height || 0);
      const resB = (b.width || 0) * (b.height || 0);
      return resB - resA;
    }
    return 0;
  });
}

function renderGallery() {
  gallery.innerHTML = '';
  imagesList.forEach((item, idx) => {
    createCardForItem(item, idx);
  });
  updateSelectedCount();
}

if (sortSelect) {
  sortSelect.addEventListener('change', () => {
    sortImagesList();
    gallery.innerHTML = '';
    renderGallery();
  });
}
const previewModal = document.getElementById('previewModal');
const modalImg = document.getElementById('modalImg');
const modalClose = previewModal ? previewModal.querySelector('.modal-close') : null;

function startExtract() {
  const url = urlInput.value.trim();
  if (!url) return showToast('Please enter a URL');
  performExtractSSE(url);
}

function showToast(message, type) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = message;
  document.body.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, 3000);
}

function showProgress() {
  // keep the progress wrapper hidden during extraction; show it only when complete
  progressWrapper.classList.add('hide');
  retryBtn.classList.add('hide');
  progressFill.style.width = '4%';
  progressText.textContent = 'Starting...';
  const bar = document.getElementById('progressBar'); if (bar) bar.setAttribute('aria-valuenow', '4');
  // start an elapsed timer for the fetch button
  extractStart = Date.now();
  if (extractTimerId) clearInterval(extractTimerId);
  extractTimerId = setInterval(() => {
    const sec = Math.floor((Date.now() - extractStart) / 1000);
    fetchBtn.textContent = `Extracting — ${sec}s`;
    fetchBtn.classList.add('loading');
    fetchBtn.disabled = true;
  }, 1000);
  // reveal filters panel when extraction starts
  try {
    const ar = document.querySelector('.actions-row');
    if (ar) ar.classList.remove('hide');
  } catch(e) {}
}

function completeProgress() {
  progressFill.style.width = '100%';
  // do not display the literal 'Done' text — keep progress text empty
  progressText.textContent = '';
  const bar = document.getElementById('progressBar'); if (bar) bar.setAttribute('aria-valuenow', '100');
  if (extractTimerId) { clearInterval(extractTimerId); extractTimerId = null; }
  fetchBtn.disabled = false;
  fetchBtn.classList.remove('loading');
  fetchBtn.textContent = originalFetchText;
  // Show progressWrapper when extraction completes
  const pw = document.getElementById('progressWrapper');
  if (pw) pw.classList.remove('hide');
}

function showErrorInProgress(msg, details) {
  progressText.textContent = msg || 'Error occurred';
  retryBtn.classList.remove('hide');
  editBtn.classList.remove('hide');
  detailsToggle.classList.remove('hide');
  if (details) { detailsPre.textContent = details; detailsPre.classList.remove('hide'); }
  if (extractTimerId) { clearInterval(extractTimerId); extractTimerId = null; }
  fetchBtn.disabled = false;
  fetchBtn.classList.remove('loading');
  fetchBtn.textContent = originalFetchText;
}

function createCardForItem(item, idx) {
  const srcUrl = item && item.url ? item.url : item;
  // Do not push to imagesList here; imagesList should be managed during extraction and sorting
  const card = document.createElement('div');
  card.className = 'card-item selectable-card';
  card.tabIndex = 0;

  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.className = 'img-checkbox';
  cb.dataset.src = srcUrl;
  cb.setAttribute('aria-label', `Select image ${idx+1}`);

  cb.addEventListener('change', () => {
    if (cb.checked) card.classList.add('selected'); else card.classList.remove('selected');
    const total = document.querySelectorAll('.img-checkbox').length;
    const checked = document.querySelectorAll('.img-checkbox:checked').length;
    const sel = document.getElementById('selectAll'); if (sel) { sel.indeterminate = (checked > 0 && checked < total); sel.checked = (checked === total); }
    updateSelectedCount();
  });

  const img = document.createElement('img');
  img.dataset.src = srcUrl; // lazy-load via observer
  img.loading = 'lazy';
  img.alt = item && item.alt ? item.alt : '';
  img.title = srcUrl;
  img.tabIndex = 0;

  // Meta row: filetype pill on left, download icon on right
  const metaRow = document.createElement('div');
  metaRow.className = 'card-meta';

  const filetype = document.createElement('div');
  filetype.className = 'filetype-pill';
  filetype.textContent = getFileTypeLabel(item, srcUrl);

  const downloadIcon = document.createElement('button');
  downloadIcon.className = 'download-icon';
  downloadIcon.type = 'button';
  downloadIcon.title = 'Download image';
  downloadIcon.setAttribute('aria-label', 'Download image');
  downloadIcon.innerHTML = '<i class="fa-solid fa-download" aria-hidden="true"></i>';
  downloadIcon.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const format = document.getElementById('formatSelect') ? document.getElementById('formatSelect').value : '';
    const urlParam = encodeURIComponent(srcUrl);
    const fParam = format ? `&format=${format}` : '';
    const ref = encodeURIComponent(lastUrl || urlInput.value || '');
    window.open(`/download?url=${urlParam}${fParam}&referer=${ref}`, '_blank');
  });

  const status = document.createElement('div');
  status.className = 'img-status';
  const ctText = item && item.contentType ? ` (${item.contentType})` : '';
  const resText = (item && item.width && item.height) ? `${item.width}x${item.height}` : '';
  if (item && item.ok === false) {
    status.textContent = 'ERR' + (resText ? ` • ${resText}` : '');
    status.style.color = '#c62828';
  } else {
    status.textContent = resText ? resText : '';
    status.style.color = '';
  }
  status.title = (item && item.url ? item.url : '') + ctText + (resText ? ` ${resText}` : '');
  status.style.marginBottom = '6px';

  let infoBtn = null;
  let errorDiv = null;
  if (item && item.error) {
    infoBtn = document.createElement('button');
    infoBtn.className = 'info-btn';
    infoBtn.type = 'button';
    infoBtn.title = item.error;
    infoBtn.textContent = 'ℹ️';

    errorDiv = document.createElement('div');
    errorDiv.className = 'img-error hide';
    errorDiv.textContent = item.error;

    infoBtn.addEventListener('click', (e) => { e.stopPropagation(); if (errorDiv.classList.contains('hide')) { errorDiv.classList.remove('hide'); } else { errorDiv.classList.add('hide'); } });
  }

  metaRow.appendChild(filetype);
  metaRow.appendChild(downloadIcon);

  img.addEventListener('click', (e) => { e.stopPropagation(); openPreview(srcUrl); });

  card.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { openPreview(srcUrl); }
    if (e.key === ' ' || e.key === 'Spacebar') { e.preventDefault(); cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); }
  });

  card.addEventListener('click', (e) => {
    if (e.target === cb || e.target === singleBtn || e.target.classList.contains('info-btn')) return;
    cb.checked = !cb.checked;
    cb.dispatchEvent(new Event('change'));
  });

  card.appendChild(cb);
  card.appendChild(img);
  card.appendChild(metaRow);
  card.appendChild(status);
  if (infoBtn) card.appendChild(infoBtn);
  if (errorDiv) card.appendChild(errorDiv);
  // card-controls removed (download moved into meta row)
  gallery.appendChild(card);
  // honor current "select all" state for dynamically added cards
  try {
    if (selectAllActive) { cb.checked = true; cb.dispatchEvent(new Event('change')); }
  } catch (e) {}
  // update counters
  updateSelectedCount();
}

async function performExtractSSE(url) {
  try {
    lastUrl = url;
    imagesList = [];
    gallery.innerHTML = '';
    // Hide actions-row before extraction
    const ar = document.querySelector('.actions-row');
    if (ar) ar.classList.add('hide');
    showProgress();

    const enc = encodeURIComponent(url);
    const src = `/extract-sse?url=${enc}`;
    const es = new EventSource(src);
    let count = 0;
    let total = null;

    es.addEventListener('open', () => {
      // connection opened
    });

    es.addEventListener('image', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        imagesList.push(data);
        createCardForItem(data, count);
        count += 1;
        // update progress if total known
        if (total) {
          const pct = Math.min(100, Math.round((count / total) * 100));
          progressFill.style.width = pct + '%';
          progressText.textContent = `${count} / ${total}`;
        } else {
          const pct = Math.min(98, 4 + Math.round(count * 6));
          progressFill.style.width = pct + '%';
          progressText.textContent = `${count} images`;
        }
      } catch (e) { console.error('Invalid image event', e); }
    });

    es.addEventListener('done', (ev) => {
      try {
        const d = ev.data ? JSON.parse(ev.data) : {};
        if (d.total) total = d.total;
      } catch (e) {}
      completeProgress();
      // initialize lazy loading after small delay
      // Sort and render gallery after extraction
      sortImagesList();
      gallery.innerHTML = '';
      renderGallery();
      setTimeout(() => {
        const lazyObserver = new IntersectionObserver((entries, obs) => {
          entries.forEach(en => {
            if (en.isIntersecting) {
              const i = en.target;
              if (i.dataset && i.dataset.src) {
                i.src = i.dataset.src;
                delete i.dataset.src;
              }
              obs.unobserve(i);
            }
          });
        }, { rootMargin: '300px' });
        document.querySelectorAll('.gallery img').forEach(img => lazyObserver.observe(img));
      }, 60);
      es.close();
    });

    es.addEventListener('error', (ev) => {
      showErrorInProgress('Extraction failed', ev.data || null);
      es.close();
    });
  } catch (err) {
    showErrorInProgress('Error: ' + (err.message || err), err.stack || '');
  }
}

// fetch button uses the form submit handler; no direct click handler to avoid duplicate submissions

// attach form submit handler (used by hero form)
if (document.getElementById('extractForm')) {
  document.getElementById('extractForm').addEventListener('submit', (e) => { e.preventDefault(); startExtract(); });
}

retryBtn.addEventListener('click', () => {
  const current = (urlInput.value || '').trim();
  const toUse = current || lastUrl;
  if (!toUse) return;
  // hide details and restart
  detailsPre.classList.add('hide');
  detailsToggle.classList.add('hide');
  retryBtn.classList.add('hide');
  editBtn.classList.add('hide');
  lastErrorDetails = null;
  // set URL input and start SSE extraction
  urlInput.value = toUse;
  startExtract();
});

editBtn.addEventListener('click', () => {
  urlInput.focus();
  urlInput.select();
});

detailsToggle.addEventListener('click', () => {
  if (detailsPre.classList.contains('hide')) {
    detailsPre.classList.remove('hide');
    detailsToggle.textContent = 'Hide Details';
  } else {
    detailsPre.classList.add('hide');
    detailsToggle.textContent = 'Details';
  }
});

// Select / Deselect buttons
if (document.getElementById('selectAllBtn')) {
  document.getElementById('selectAllBtn').addEventListener('click', (e) => {
    selectAllActive = true;
    const checkboxes = document.querySelectorAll('.img-checkbox');
    checkboxes.forEach(c => { c.checked = true; c.dispatchEvent(new Event('change')); });
  });
}
if (document.getElementById('deselectAllBtn')) {
  document.getElementById('deselectAllBtn').addEventListener('click', (e) => {
    selectAllActive = false;
    const checkboxes = document.querySelectorAll('.img-checkbox');
    checkboxes.forEach(c => { c.checked = false; c.dispatchEvent(new Event('change')); });
  });
}

document.getElementById('downloadSelected').addEventListener('click', async () => {
  const format = document.getElementById('formatSelect').value;
  const checkboxes = Array.from(document.querySelectorAll('.img-checkbox')).filter(c => c.checked);
  if (checkboxes.length === 0) return showToast('No images selected');
  const images = checkboxes.map(c => c.dataset.src);
  try {
    const res = await fetch('/download-zip', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ images, format, referer: (lastUrl || urlInput.value || '') }) });
    if (!res.ok) throw new Error('Failed to create ZIP');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'images.zip';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast('Error: ' + err.message);
  }
});

// Preview modal helpers
const modalPrev = previewModal ? previewModal.querySelector('.modal-prev') : null;
const modalNext = previewModal ? previewModal.querySelector('.modal-next') : null;
const modalFormatSelect = previewModal ? previewModal.querySelector('#modalFormatSelect') : null;
const modalDownloadBtn = previewModal ? previewModal.querySelector('#modalDownloadBtn') : null;

function openPreview(src) {
  if (!previewModal) return window.open(src, '_blank');
  // store last focused element to restore later
  lastFocusedElement = document.activeElement;
  modalImg.src = src;
  currentIndex = imagesList.indexOf(src);
  previewModal.classList.remove('hide');
  previewModal.setAttribute('aria-hidden', 'false');
  // move focus into modal for accessibility
  setTimeout(() => { if (modalClose) modalClose.focus(); }, 60);
}

function closePreview() {
  if (!previewModal) return;
  previewModal.classList.add('hide');
  previewModal.setAttribute('aria-hidden', 'true');
  modalImg.src = '';
  currentIndex = -1;
  // restore focus
  try { if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') lastFocusedElement.focus(); } catch (e) {}
}

function showPrev() {
  if (currentIndex <= 0) return;
  currentIndex -= 1;
  const src = imagesList[currentIndex];
  modalImg.src = src;
}

function showNext() {
  if (currentIndex === -1) return;
  if (currentIndex >= imagesList.length - 1) return;
  currentIndex += 1;
  const src = imagesList[currentIndex];
  modalImg.src = src;
}

if (previewModal) {
  previewModal.addEventListener('click', (e) => {
    if (e.target && e.target.dataset && e.target.dataset.close) closePreview();
  });
  if (modalClose) modalClose.addEventListener('click', closePreview);
  if (modalPrev) modalPrev.addEventListener('click', (e) => { e.stopPropagation(); showPrev(); });
  if (modalNext) modalNext.addEventListener('click', (e) => { e.stopPropagation(); showNext(); });
  if (modalDownloadBtn) modalDownloadBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const format = (modalFormatSelect && modalFormatSelect.value) ? modalFormatSelect.value : '';
    const urlParam = encodeURIComponent(modalImg.src || '');
    const fParam = format ? `&format=${format}` : '';
    const ref = encodeURIComponent(lastUrl || urlInput.value || '');
    const downloadUrl = `/download?url=${urlParam}${fParam}&referer=${ref}`;
    try {
      const r = await fetch(downloadUrl);
      if (!r.ok) throw new Error('Download failed');
      const disposition = r.headers.get('content-disposition') || '';
      let filename = 'image';
      const m = /filename\*?=([^;]+)/i.exec(disposition);
      if (m && m[1]) {
        filename = m[1].trim().replace(/(^"|"$)/g, '');
      } else {
        try {
          const urlObj = new URL(modalImg.src);
          filename = urlObj.pathname.split('/').pop() || filename;
        } catch (e) {}
      }
      const blob = await r.blob();
      const obj = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = obj;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(obj);
    } catch (err) {
      showToast('Download failed: ' + (err.message || err));
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return closePreview();
    if (e.key === 'ArrowLeft') return showPrev();
    if (e.key === 'ArrowRight') return showNext();
  });
}

// basic keyboard navigation between cards
document.addEventListener('keydown', (e) => {
  const focus = document.activeElement;
  if (!focus) return;
  if (!focus.classList || !focus.classList.contains('selectable-card')) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    e.preventDefault(); const next = focus.nextElementSibling; if (next) next.focus();
  }
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    e.preventDefault(); const prev = focus.previousElementSibling; if (prev) prev.focus();
  }
});

// mark active nav link based on current path
try {
  const navLinks = document.querySelectorAll('.site-nav .nav-link');
  const path = (location.pathname || '/');
  navLinks.forEach(a => {
    try {
      const href = new URL(a.href).pathname;
      if (href === path || (href === '/' && path === '/')) {
        a.classList.add('active');
      } else {
        a.classList.remove('active');
      }
    } catch (e) {}
  });
} catch (e) {}

// Mobile menu toggle behavior
try {
  const header = document.querySelector('.site-header');
  const mobileToggle = document.querySelector('.mobile-menu-toggle');
  const primaryNav = document.getElementById('primary-navigation');
  if (mobileToggle && header && primaryNav) {
    mobileToggle.addEventListener('click', (e) => {
      const open = header.classList.toggle('menu-open');
      mobileToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
      // focus first link when opened
      if (open) {
        const first = primaryNav.querySelector('.nav-link'); if (first) first.focus();
      }
    });

    // close menu when a nav link is clicked
    primaryNav.addEventListener('click', (e) => {
      if (e.target && e.target.classList && e.target.classList.contains('nav-link')) {
        header.classList.remove('menu-open');
        mobileToggle.setAttribute('aria-expanded', 'false');
      }
    });

    // close on Escape or outside click
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { header.classList.remove('menu-open'); mobileToggle.setAttribute('aria-expanded', 'false'); }
    });
    document.addEventListener('click', (e) => {
      if (!header.contains(e.target)) { header.classList.remove('menu-open'); mobileToggle.setAttribute('aria-expanded', 'false'); }
    });
    // ensure nav is hidden when resizing larger screens
    window.addEventListener('resize', () => { if (window.innerWidth > 920) { header.classList.remove('menu-open'); mobileToggle.setAttribute('aria-expanded', 'false'); } });
  }
} catch (e) { console.error(e); }
