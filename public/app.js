const tabs = document.querySelectorAll('.tab-btn');
const panels = document.querySelectorAll('.tab-panel');
const apkForm = document.getElementById('apkForm');
const appNameInput = document.getElementById('appName');
const packageIdInput = document.getElementById('packageId');
const buildBtn = document.getElementById('buildBtn');
const formError = document.getElementById('formError');

const statusBox = document.getElementById('statusBox');
const statusTitle = document.getElementById('statusTitle');
const statusSub = document.getElementById('statusSub');
const timerBadge = document.getElementById('timerBadge');
const progressBar = document.getElementById('progressBar');
const step1 = document.getElementById('step1');
const step2 = document.getElementById('step2');
const step3 = document.getElementById('step3');
const downloadArea = document.getElementById('downloadArea');
const downloadLink = document.getElementById('downloadLink');
const newBuildBtn = document.getElementById('newBuildBtn');

let pollInterval = null;
let timerInterval = null;
let buildStartTime = 0;
let userEditedPackageId = false;

// Tab switching
tabs.forEach((btn) => {
  btn.addEventListener('click', () => {
    tabs.forEach((t) => {
      t.classList.remove('active');
      t.setAttribute('aria-selected', 'false');
    });
    panels.forEach((p) => p.classList.remove('active'));

    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

// Auto-generate Package ID jab tak user manually edit na kare
packageIdInput.addEventListener('input', () => {
  userEditedPackageId = packageIdInput.value.trim().length > 0;
});

appNameInput.addEventListener('input', () => {
  if (userEditedPackageId) return;
  const slug = appNameInput.value
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 20);
  packageIdInput.value = slug ? `com.app.${slug}` : '';
});

function showError(msg) {
  formError.textContent = msg;
  formError.classList.remove('hidden');
}

function clearError() {
  formError.textContent = '';
  formError.classList.add('hidden');
}

function formatTime(seconds) {
  const m = String(Math.floor(seconds / 60)).padStart(2, '0');
  const s = String(seconds % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function stopIntervals() {
  if (pollInterval) clearInterval(pollInterval);
  if (timerInterval) clearInterval(timerInterval);
  pollInterval = null;
  timerInterval = null;
}

function startTracking(buildId) {
  stopIntervals();
  buildStartTime = Date.now();

  statusBox.classList.remove('hidden');
  downloadArea.classList.add('hidden');
  statusTitle.textContent = 'Building your Android APK...';
  statusSub.textContent = 'Compiling Capacitor project and signing release APK (usually 2 to 4 minutes).';
  progressBar.style.width = '18%';
  progressBar.style.background = '#2563eb';

  step1.className = 'step-chip done';
  step2.className = 'step-chip active';
  step3.className = 'step-chip';

  timerInterval = setInterval(() => {
    const elapsed = Math.floor((Date.now() - buildStartTime) / 1000);
    timerBadge.textContent = formatTime(elapsed);

    // Smooth visual progress estimate (max 92% jab tak real APK ready na ho)
    const pct = Math.min(92, 18 + Math.floor((elapsed / 160) * 74));
    progressBar.style.width = `${pct}%`;
  }, 1000);

  pollInterval = setInterval(async () => {
    try {
      const res = await fetch(`/api/status/${encodeURIComponent(buildId)}`);
      if (!res.ok) return;
      const data = await res.json();

      if (data.status === 'ready' && data.downloadUrl) {
        stopIntervals();
        progressBar.style.width = '100%';
        progressBar.style.background = '#16a34a';
        step2.className = 'step-chip done';
        step3.className = 'step-chip done';
        statusTitle.textContent = 'Your Signed APK is Ready';
        statusSub.textContent = 'Download and install directly on any Android device.';
        downloadLink.href = data.downloadUrl;
        downloadArea.classList.remove('hidden');
        buildBtn.disabled = false;
      } else if (data.status === 'failed') {
        stopIntervals();
        progressBar.style.width = '100%';
        progressBar.style.background = '#dc2626';
        statusTitle.textContent = 'Build Failed';
        statusSub.textContent = 'Check your Website URL, Package ID, or Icon file and try again.';
        buildBtn.disabled = false;
      }
    } catch (_err) {
      // Network glitch par agle poll ka wait karein
    }
  }, 5000);
}

apkForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearError();

  const formData = new FormData(apkForm);
  buildBtn.disabled = true;

  try {
    const res = await fetch('/api/build', {
      method: 'POST',
      body: formData
    });
    const data = await res.json();

    if (!res.ok) {
      showError(data.error || 'Build start nahi ho paya.');
      buildBtn.disabled = false;
      return;
    }

    startTracking(data.buildId);
  } catch (_err) {
    showError('Server se connect nahi ho paya. Thodi der baad try karein.');
    buildBtn.disabled = false;
  }
});

newBuildBtn.addEventListener('click', () => {
  stopIntervals();
  apkForm.reset();
  userEditedPackageId = false;
  statusBox.classList.add('hidden');
  buildBtn.disabled = false;
});
