require('dotenv').config();
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Temporary folder uploaded app icons ke liye
const uploadsDir = path.join(__dirname, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });
app.use('/uploads', express.static(uploadsDir));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.png';
    cb(null, `icon-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new Error('Sirf PNG, JPG ya WEBP image upload karein.'));
  }
});

// Active builds track karne ke liye memory store
const builds = new Map();

const GITHUB_OWNER = process.env.GITHUB_OWNER;
const GITHUB_REPO = process.env.GITHUB_REPO || 'apk-build-engine';
const GITHUB_PAT = process.env.GITHUB_PAT;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

// 1. Naya APK build start karna
app.post('/api/build', (req, res) => {
  upload.single('iconFile')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ error: uploadErr.message });
    }

    try {
      const appName = (req.body.appName || '').trim().slice(0, 40);
      const packageId = (req.body.packageId || '').trim().toLowerCase();
      const targetUrl = (req.body.targetUrl || '').trim();
      let iconUrl = (req.body.iconUrl || '').trim();

      if (!appName) {
        return res.status(400).json({ error: 'App Name dalna zaroori hai.' });
      }

      const pkgRegex = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
      if (!pkgRegex.test(packageId)) {
        return res.status(400).json({
          error: 'Valid Package ID dalein (jaise com.myapp.demo, sirf small letters).'
        });
      }

      if (!/^https?:\/\/.+/i.test(targetUrl)) {
        return res.status(400).json({
          error: 'Website URL http:// ya https:// se start hona chahiye.'
        });
      }

      if (!GITHUB_OWNER || !GITHUB_PAT) {
        return res.status(500).json({
          error: 'Server environment variables (GITHUB_OWNER / GITHUB_PAT) missing hain.'
        });
      }

      const buildId = `apk-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      const baseUrl =
        process.env.PUBLIC_URL ||
        process.env.RENDER_EXTERNAL_URL ||
        `${req.protocol}://${req.get('host')}`;

      if (req.file) {
        iconUrl = `${baseUrl}/uploads/${req.file.filename}`;
      }

      const ghRes = await fetch(
        `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/actions/workflows/build-apk.yml/dispatches`,
        {
          method: 'POST',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${GITHUB_PAT}`,
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28'
          },
          body: JSON.stringify({
            ref: 'main',
            inputs: {
              build_id: buildId,
              build_mode: 'url',
              app_name: appName,
              package_id: packageId,
              target_url: targetUrl,
              icon_url: iconUrl
            }
          })
        }
      );

      if (!ghRes.ok) {
        const errText = await ghRes.text();
        console.error('GitHub dispatch error:', ghRes.status, errText);
        return res.status(502).json({
          error: 'Build engine trigger nahi ho paya. GitHub Token permissions check karein.'
        });
      }

      builds.set(buildId, {
        buildId,
        appName,
        packageId,
        status: 'building',
        downloadUrl: null,
        iconPath: req.file ? req.file.path : null,
        createdAt: Date.now()
      });

      res.json({ ok: true, buildId, status: 'building' });
    } catch (err) {
      console.error(err);
      res.status(500).json({ error: 'Build start karte waqt internal error aaya.' });
    }
  });
});

// 2. GitHub Actions se build complete hone ka webhook receive karna
app.post('/api/webhook', (req, res) => {
  const secret = req.headers['x-webhook-secret'];
  if (WEBHOOK_SECRET && secret !== WEBHOOK_SECRET) {
    return res.status(401).json({ error: 'Unauthorized webhook' });
  }

  const { buildId, status, downloadUrl } = req.body || {};
  if (!buildId) {
    return res.status(400).json({ error: 'buildId missing' });
  }

  const existing = builds.get(buildId) || { buildId, createdAt: Date.now() };
  existing.status = status === 'success' ? 'ready' : 'failed';
  existing.downloadUrl = status === 'success' ? downloadUrl : null;
  builds.set(buildId, existing);

  // Temporary uploaded icon delete karna
  if (existing.iconPath && fs.existsSync(existing.iconPath)) {
    fs.unlink(existing.iconPath, () => {});
    existing.iconPath = null;
  }

  res.json({ ok: true });
});

// 3. Frontend polling endpoint (live status + fallback GitHub Release check)
app.get('/api/status/:buildId', async (req, res) => {
  const { buildId } = req.params;
  if (!/^apk-[a-z0-9-]+$/.test(buildId)) {
    return res.status(400).json({ error: 'Invalid buildId' });
  }

  let record = builds.get(buildId);

  // Agar webhook miss ho ya server restart hua ho, to 75 sec baad direct GitHub Release check karein
  const shouldCheckRelease =
    !record || (record.status === 'building' && Date.now() - record.createdAt > 75000);

  if (shouldCheckRelease && GITHUB_OWNER && GITHUB_PAT) {
    try {
      const relRes = await fetch(
        `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tags/build-${buildId}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${GITHUB_PAT}`
          }
        }
      );

      if (relRes.ok) {
        const relData = await relRes.json();
        const apkAsset = (relData.assets || []).find((a) => a.name.endsWith('.apk'));
        if (apkAsset) {
          record = {
            ...(record || { buildId }),
            status: 'ready',
            downloadUrl: apkAsset.browser_download_url
          };
          builds.set(buildId, record);
        }
      }
    } catch (err) {
      console.warn('Release fallback check skipped:', err.message);
    }
  }

  if (!record) {
    return res.json({ buildId, status: 'building', downloadUrl: null });
  }

  res.json({
    buildId: record.buildId,
    appName: record.appName || '',
    status: record.status,
    downloadUrl: record.downloadUrl
  });
});

app.listen(PORT, () => {
  console.log(`APK Builder server running on port ${PORT}`);
});
