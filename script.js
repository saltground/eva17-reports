// ============================================================
// script.js — Google Drive API 連携ビューワー
// ============================================================

// --- State ---
let tacticsFiles = [];   // { id, name }
let reviewFiles  = [];   // { id, name }
let imgFileMap   = {};   // filename → fileId
let imgBlobCache = {};   // fileId  → objectURL
let fileMap      = {};   // dateVal → Set of hallNames
let currentSlides = [];
let currentIndex  = 0;
let tokenClient   = null;
let accessToken   = null;

// タッチスワイプ用
let touchStartX = 0;
let touchStartY = 0;

// --- DOM Elements ---
const loginSection    = document.getElementById('loginSection');
const appSection      = document.getElementById('appSection');
const loginStatus     = document.getElementById('loginStatus');
const dateSelect      = document.getElementById('dateSelect');
const hallSelect      = document.getElementById('hallSelect');
const loadBtn         = document.getElementById('loadBtn');
const radios          = document.querySelectorAll('input[name="reportType"]');
const statusMsg       = document.getElementById('statusMsg');
const slidesContainer = document.getElementById('slidesContainer');
const welcomeMessage  = document.getElementById('welcomeMessage');
const slideControls   = document.getElementById('slideControls');
const prevBtn         = document.getElementById('prevBtn');
const nextBtn         = document.getElementById('nextBtn');
const currentSlideNum = document.getElementById('currentSlideNum');
const totalSlideNum   = document.getElementById('totalSlideNum');

// ============================================================
// Google Auth (Google Identity Services)
// ============================================================
window.addEventListener('DOMContentLoaded', () => {
    gapi.load('client', initGapiClient);
});

async function initGapiClient() {
    await gapi.client.init({
        discoveryDocs: ['https://www.googleapis.com/discovery/v1/apis/drive/v3/rest'],
    });

    tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope: 'https://www.googleapis.com/auth/drive.readonly',
        callback: async (response) => {
            if (response.error) {
                loginStatus.textContent = `ログインエラー: ${response.error}`;
                return;
            }
            accessToken = response.access_token;
            gapi.client.setToken({ access_token: accessToken });
            await onSignedIn();
        },
    });
}

function handleLoginClick() {
    loginStatus.textContent = '認証中...';
    tokenClient.requestAccessToken({ prompt: '' });
}

function handleLogout() {
    google.accounts.oauth2.revoke(accessToken, () => {});
    accessToken = null;
    gapi.client.setToken(null);
    tacticsFiles = [];
    reviewFiles  = [];
    imgFileMap   = {};
    imgBlobCache = {};
    appSection.classList.add('hidden');
    loginSection.classList.remove('hidden');
    loginStatus.textContent = '';
}

async function onSignedIn() {
    loginSection.classList.add('hidden');
    appSection.classList.remove('hidden');
    statusMsg.textContent = 'ファイル一覧を読み込んでいます...';

    try {
        const [tacticsRes, reviewRes] = await Promise.all([
            gapi.client.drive.files.list({
                q: `'${DRIVE_FOLDER_IDS.tactics_3days}' in parents and name contains '_tactics.md' and trashed=false`,
                fields: 'files(id,name)',
                pageSize: 1000,
                orderBy: 'name desc',
            }),
            gapi.client.drive.files.list({
                q: `'${DRIVE_FOLDER_IDS.reviews_3days}' in parents and name contains '_review.md' and trashed=false`,
                fields: 'files(id,name)',
                pageSize: 1000,
                orderBy: 'name desc',
            })
        ]);

        tacticsFiles = tacticsRes.result.files  || [];
        reviewFiles  = reviewRes.result.files   || [];

        // 画像名 → fileId マップ (件数が多い場合を考慮してページネーションで全件取得)
        let imgFiles = [];
        let pageToken = null;
        do {
            const imgRes = await gapi.client.drive.files.list({
                q: `'${DRIVE_FOLDER_IDS.img}' in parents and trashed=false`,
                fields: 'nextPageToken, files(id,name)',
                pageSize: 1000,
                pageToken: pageToken
            });
            imgFiles = imgFiles.concat(imgRes.result.files || []);
            pageToken = imgRes.result.nextPageToken;
        } while (pageToken);

        imgFiles.forEach(f => { imgFileMap[f.name] = f.id; });

        statusMsg.textContent = '';
        updateDropdowns();

    } catch (err) {
        statusMsg.textContent = `読み込みエラー: ${err.message}`;
        console.error(err);
    }
}

// ============================================================
// ドロップダウン制御
// ============================================================
function updateDropdowns(preserveDate = false) {
    const type = document.querySelector('input[name="reportType"]:checked').value;
    const files = type === 'tactics' ? tacticsFiles : reviewFiles;

    const dates = new Set();
    fileMap = {};

    files.forEach(file => {
        const match = file.name.match(/^(\d{4})(\d{2})(\d{2})_(.*)_(tactics|review)\.md$/);
        if (match) {
            const dateKey = `${match[1]}/${match[2]}/${match[3]}`;
            const dateVal = `${match[1]}${match[2]}${match[3]}`;
            dates.add(dateKey);
            if (!fileMap[dateVal]) fileMap[dateVal] = new Set();
            fileMap[dateVal].add(match[4]);
        }
    });

    const sortedDates = Array.from(dates).sort((a, b) => b.localeCompare(a));
    const prevDate = dateSelect.value;

    dateSelect.innerHTML = sortedDates.length > 0
        ? ''
        : '<option value="">データなし</option>';

    sortedDates.forEach(date => {
        const opt = document.createElement('option');
        opt.value = date.replace(/\//g, '');
        opt.textContent = date;
        dateSelect.appendChild(opt);
    });

    if (preserveDate && prevDate && fileMap[prevDate]) {
        dateSelect.value = prevDate;
    }

    updateHallDropdown();
}

function updateHallDropdown() {
    const selectedDate = dateSelect.value;
    const halls = fileMap[selectedDate]
        ? Array.from(fileMap[selectedDate]).sort()
        : [];

    hallSelect.innerHTML = halls.length > 0
        ? ''
        : '<option value="">データなし</option>';

    halls.forEach(hall => {
        const opt = document.createElement('option');
        opt.value = hall;
        opt.textContent = hall;
        hallSelect.appendChild(opt);
    });
}

dateSelect.addEventListener('change', updateHallDropdown);
radios.forEach(r => r.addEventListener('change', updateDropdowns));

// ============================================================
// レポート読み込み
// ============================================================
loadBtn.addEventListener('click', async () => {
    statusMsg.textContent = '';
    const type    = document.querySelector('input[name="reportType"]:checked').value;
    const rawDate = dateSelect.value;
    const hall    = hallSelect.value;
    if (!rawDate || !hall) return;

    const suffix   = type === 'tactics' ? 'tactics' : 'review';
    const filename = `${rawDate}_${hall}_${suffix}.md`;

    const files    = type === 'tactics' ? tacticsFiles : reviewFiles;
    const fileObj  = files.find(f => f.name === filename);

    if (!fileObj) {
        statusMsg.textContent = '該当するファイルが存在しません';
        return;
    }

    statusMsg.textContent = '読み込み中...';
    try {
        const mdText = await fetchDriveFileText(fileObj.id);
        await parseAndGenerateSlides(mdText);

        welcomeMessage.classList.add('hidden');
        slidesContainer.classList.remove('hidden');
        if (slideControls) slideControls.classList.remove('hidden');
        goToSlide(0);
        statusMsg.textContent = '';
    } catch (err) {
        statusMsg.textContent = `エラー: ${err.message}`;
    }
});

// ============================================================
// Google Drive API ファイル取得
// ============================================================
async function fetchDriveFileText(fileId) {
    // gapi.client.drive.files.get with alt=media
    const res = await gapi.client.request({
        path: `https://www.googleapis.com/drive/v3/files/${fileId}`,
        params: { alt: 'media' },
    });
    return res.body;
}

async function fetchImageBlobUrl(fileId) {
    if (imgBlobCache[fileId]) return imgBlobCache[fileId];

    const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    imgBlobCache[fileId] = url;
    return url;
}

// ============================================================
// Markdown → スライド変換（画像パスをDriveURLに差し替え）
// ============================================================
async function parseAndGenerateSlides(mdText) {
    const blocks = mdText
        .split(/(?=^## )/m)
        .filter(b => b.trim().length > 0);

    slidesContainer.innerHTML = '';
    currentSlides = [];

    for (const block of blocks) {
        const slideDiv = document.createElement('div');
        slideDiv.className = 'slide';
        slideDiv.innerHTML = marked.parse(block);

        // 画像パスを Drive Blob URL に置換
        await fixImageSrcs(slideDiv);

        slidesContainer.appendChild(slideDiv);
        currentSlides.push(slideDiv);
    }

    totalSlideNum.textContent = currentSlides.length;
    bindCardClicks();
    bindSwipeEvents();
}

async function fixImageSrcs(containerEl) {
    const imgs = containerEl.querySelectorAll('img');
    const promises = Array.from(imgs).map(async img => {
        const src = img.getAttribute('src') || '';
        const filename = src.split('/').pop();
        const fileId = imgFileMap[filename];
        if (!fileId) {
            img.style.display = 'none';
            return;
        }
        try {
            img.src = await fetchImageBlobUrl(fileId);
        } catch {
            img.style.display = 'none';
        }
    });
    await Promise.all(promises);
}

// ============================================================
// スライドナビゲーション
// ============================================================
function goToSlide(index) {
    if (index < 0 || index >= currentSlides.length) return;
    currentSlides.forEach(s => s.classList.remove('active', 'prev-exit'));
    for (let i = 0; i < index; i++) currentSlides[i].classList.add('prev-exit');
    currentSlides[index].classList.add('active');
    currentIndex = index;
    currentSlideNum.textContent = currentIndex + 1;
    if (prevBtn) prevBtn.disabled = currentIndex === 0;
    if (nextBtn) nextBtn.disabled = currentIndex === currentSlides.length - 1;
}

if (prevBtn) prevBtn.addEventListener('click', () => goToSlide(currentIndex - 1));
if (nextBtn) nextBtn.addEventListener('click', () => goToSlide(currentIndex + 1));

// キーボード操作
document.addEventListener('keydown', e => {
    if (slidesContainer.classList.contains('hidden')) return;
    const modal = document.getElementById('cardModal');
    if (modal && !modal.classList.contains('hidden')) return;
    if (e.key === 'ArrowRight' || e.key === ' ') goToSlide(currentIndex + 1);
    else if (e.key === 'ArrowLeft') goToSlide(currentIndex - 1);
});

// ============================================================
// タッチスワイプ（iPhone対応）
// ============================================================
function bindSwipeEvents() {
    slidesContainer.addEventListener('touchstart', e => {
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
    }, { passive: true });

    slidesContainer.addEventListener('touchend', e => {
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        // 水平方向のスワイプのみ反応（縦スクロールと区別）
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 50) {
            if (dx < 0) goToSlide(currentIndex + 1); // 左スワイプ → 次へ
            else         goToSlide(currentIndex - 1); // 右スワイプ → 前へ
        }
    }, { passive: true });
}

// ============================================================
// カードモーダル（タップで拡大）
// ============================================================
function bindCardClicks() {
    const cards     = document.querySelectorAll('.machine-card');
    const modal     = document.getElementById('cardModal');
    const modalBody = document.getElementById('modalBody');

    cards.forEach(card => {
        card.addEventListener('click', () => {
            modalBody.innerHTML = card.innerHTML;
            modal.classList.remove('hidden');
        });
    });
}

const modalEl = document.getElementById('cardModal');
if (modalEl) {
    modalEl.addEventListener('click', e => {
        if (e.target.id === 'cardModal' || e.target.classList.contains('close-modal')) {
            modalEl.classList.add('hidden');
        }
    });
}

document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modalEl && !modalEl.classList.contains('hidden')) {
        modalEl.classList.add('hidden');
    }
});
