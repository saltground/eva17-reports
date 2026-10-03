// ============================================================
// script.js — Google Drive API 連携ビューワー
// ============================================================

// --- State ---
let tacticsFiles = [];   // { id, name }
let reviewFiles  = [];   // { id, name }
let allParsedFiles = []; // パース済みファイル情報オブジェクト一覧
let imgFileMap   = {};   // filename → fileId
let imgBlobCache = {};   // fileId  → objectURL
let currentSlides = [];
let currentIndex  = 0;
let tokenClient   = null;
let accessToken   = null;

let currentCategory = 'pachinko'; // 'pachinko' | 'slot'
let currentScope    = 'machine';  // 'machine' | 'hall_all'
let hallCategories  = {};         // hallName → Set of categories ('pachinko' | 'slot')

// タッチスワイプ用
let touchStartX = 0;
let touchStartY = 0;

// --- DOM Elements ---
const loginSection    = document.getElementById('loginSection');
const appSection      = document.getElementById('appSection');
const loginStatus     = document.getElementById('loginStatus');
const catTabs         = document.querySelectorAll('.category-tab');
const viewScopeRadios = document.querySelectorAll('input[name="viewScope"]');
const reportTypeGroup = document.getElementById('reportTypeGroup');
const reviewRadioLabel= document.getElementById('reviewRadioLabel');
const machineGroup    = document.getElementById('machineGroup');
const machineSelect   = document.getElementById('machineSelect');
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
    initCategoryTabs();
    initScopeRadios();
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
    allParsedFiles = [];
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
                q: `'${DRIVE_FOLDER_IDS.tactics_3days}' in parents and name contains '.md' and trashed=false`,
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

        // パース処理
        parseAllFiles();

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
// ファイル情報パース & 機種分類
// ============================================================
function classifyMachineCategory(machineName) {
    if (!machineName) return 'pachinko';
    const m = machineName.toLowerCase();
    if (
        m.startsWith('l ') ||
        m.startsWith('l') ||
        m.includes('slot') ||
        m.includes('スロット') ||
        m.includes('ヴヴヴ') ||
        m.includes('ヴァルヴレイヴ') ||
        (m.includes('喰種') && !m.includes('デカへそ') && !m.includes('超デカ') && !m.includes('ｅ') && !m.includes('e東京'))
    ) {
        return 'slot';
    }
    return 'pachinko';
}

function parseAllFiles() {
    allParsedFiles = [];
    hallCategories = {};

    const rawFiles = [
        ...tacticsFiles.map(f => ({ ...f, folder: 'tactics' })),
        ...reviewFiles.map(f => ({ ...f, folder: 'reviews' }))
    ];

    rawFiles.forEach(file => {
        // 1. ホール全体ランキング: {YYYYMMDD}_{hall}_hall_all_ranking.md
        const rankingMatch = file.name.match(/^(\d{8})_(.*)_hall_all_ranking\.md$/);
        if (rankingMatch) {
            allParsedFiles.push({
                id: file.id,
                name: file.name,
                date: rankingMatch[1],
                hall: rankingMatch[2],
                isHallAll: true,
                reportType: 'tactics',
                machine: '',
                category: 'both' // 後で店舗のサポートカテゴリに合わせてフィルタ
            });
            return;
        }

        // 2. 機種別: {YYYYMMDD}_{hall}_{machine}_{tactics|review}.md
        const machineMatch = file.name.match(/^(\d{8})_(.*?)_(.*?)_(tactics|review)\.md$/);
        if (machineMatch) {
            const hall = machineMatch[2];
            const machine = machineMatch[3];
            const reportType = machineMatch[4] === 'review' ? 'reviews' : 'tactics';
            const cat = classifyMachineCategory(machine);

            if (!hallCategories[hall]) hallCategories[hall] = new Set();
            hallCategories[hall].add(cat);

            allParsedFiles.push({
                id: file.id,
                name: file.name,
                date: machineMatch[1],
                hall: hall,
                isHallAll: false,
                reportType: reportType,
                machine: machine,
                category: cat
            });
            return;
        }

        // 3. 旧形式: {YYYYMMDD}_{hall}_{tactics|review}.md
        const oldMatch = file.name.match(/^(\d{8})_(.*?)_(tactics|review)\.md$/);
        if (oldMatch) {
            const hall = oldMatch[2];
            const reportType = oldMatch[3] === 'review' ? 'reviews' : 'tactics';
            const cat = 'pachinko';

            if (!hallCategories[hall]) hallCategories[hall] = new Set();
            hallCategories[hall].add(cat);

            allParsedFiles.push({
                id: file.id,
                name: file.name,
                date: oldMatch[1],
                hall: hall,
                isHallAll: false,
                reportType: reportType,
                machine: 'エヴァンゲリオン',
                category: cat
            });
        }
    });
}

// ============================================================
// UIイベントリスナー初期化
// ============================================================
function initCategoryTabs() {
    catTabs.forEach(tab => {
        tab.addEventListener('click', () => {
            catTabs.forEach(t => t.classList.remove('active'));
            tab.classList.add('active');
            currentCategory = tab.dataset.category;
            updateDropdowns();
        });
    });
}

function initScopeRadios() {
    viewScopeRadios.forEach(radio => {
        radio.addEventListener('change', () => {
            currentScope = document.querySelector('input[name="viewScope"]:checked').value;
            handleScopeChange();
            updateDropdowns();
        });
    });
}

function handleScopeChange() {
    if (currentScope === 'hall_all') {
        // 店舗全体ランキングモード
        if (machineGroup) machineGroup.classList.add('hidden');
        // ランキングは戦術のみのため振り返りを無効化
        const tacticsRadio = document.querySelector('input[name="reportType"][value="tactics"]');
        if (tacticsRadio) tacticsRadio.checked = true;
        if (reviewRadioLabel) reviewRadioLabel.classList.add('disabled');
        const reviewInput = reviewRadioLabel ? reviewRadioLabel.querySelector('input') : null;
        if (reviewInput) reviewInput.disabled = true;
    } else {
        // 機種別モード
        if (machineGroup) machineGroup.classList.remove('hidden');
        if (reviewRadioLabel) reviewRadioLabel.classList.remove('disabled');
        const reviewInput = reviewRadioLabel ? reviewRadioLabel.querySelector('input') : null;
        if (reviewInput) reviewInput.disabled = false;
    }
}

// ============================================================
// ドロップダウン制御
// ============================================================
function getFilteredFiles() {
    const reportType = document.querySelector('input[name="reportType"]:checked')
        ? document.querySelector('input[name="reportType"]:checked').value
        : 'tactics';

    return allParsedFiles.filter(f => {
        // 1. スコープ判定
        if (currentScope === 'hall_all') {
            if (!f.isHallAll) return false;
            // 店舗全体ファイルの場合、そのホールが選択中カテゴリを持っているか確認
            const supported = hallCategories[f.hall];
            if (supported && !supported.has(currentCategory)) return false;
            return true;
        } else {
            if (f.isHallAll) return false;
            if (f.category !== currentCategory) return false;
            if (f.reportType !== reportType) return false;
            return true;
        }
    });
}

function updateDropdowns(preserveSelection = false) {
    const matchedFiles = getFilteredFiles();
    const dates = new Set();

    matchedFiles.forEach(f => dates.add(f.date));
    const sortedDates = Array.from(dates).sort((a, b) => b.localeCompare(a));

    const prevDate = dateSelect.value;
    dateSelect.innerHTML = sortedDates.length > 0 ? '' : '<option value="">データなし</option>';

    sortedDates.forEach(date => {
        const opt = document.createElement('option');
        opt.value = date;
        opt.textContent = `${date.substring(0, 4)}/${date.substring(4, 6)}/${date.substring(6, 8)}`;
        dateSelect.appendChild(opt);
    });

    if (preserveSelection && prevDate && dates.has(prevDate)) {
        dateSelect.value = prevDate;
    }

    updateHallDropdown(preserveSelection);
}

function updateHallDropdown(preserveSelection = false) {
    const selectedDate = dateSelect.value;
    const matchedFiles = getFilteredFiles().filter(f => f.date === selectedDate);
    const halls = new Set();

    matchedFiles.forEach(f => halls.add(f.hall));
    const sortedHalls = Array.from(halls).sort();

    const prevHall = hallSelect.value;
    hallSelect.innerHTML = sortedHalls.length > 0 ? '' : '<option value="">データなし</option>';

    sortedHalls.forEach(hall => {
        const opt = document.createElement('option');
        opt.value = hall;
        opt.textContent = hall;
        hallSelect.appendChild(opt);
    });

    if (preserveSelection && prevHall && halls.has(prevHall)) {
        hallSelect.value = prevHall;
    }

    updateMachineDropdown(preserveSelection);
}

function updateMachineDropdown(preserveSelection = false) {
    if (currentScope === 'hall_all') return;

    const selectedDate = dateSelect.value;
    const selectedHall = hallSelect.value;
    const matchedFiles = getFilteredFiles().filter(f => f.date === selectedDate && f.hall === selectedHall);
    const machines = new Set();

    matchedFiles.forEach(f => machines.add(f.machine));
    const sortedMachines = Array.from(machines).sort();

    const prevMachine = machineSelect.value;
    machineSelect.innerHTML = sortedMachines.length > 0 ? '' : '<option value="">データなし</option>';

    sortedMachines.forEach(machine => {
        const opt = document.createElement('option');
        opt.value = machine;
        opt.textContent = machine;
        machineSelect.appendChild(opt);
    });

    if (preserveSelection && prevMachine && machines.has(prevMachine)) {
        machineSelect.value = prevMachine;
    }
}

dateSelect.addEventListener('change', () => updateHallDropdown(false));
hallSelect.addEventListener('change', () => updateMachineDropdown(false));
radios.forEach(r => r.addEventListener('change', () => updateDropdowns(true)));

// ============================================================
// レポート読み込み
// ============================================================
loadBtn.addEventListener('click', async () => {
    statusMsg.textContent = '';
    const rawDate = dateSelect.value;
    const hall    = hallSelect.value;
    if (!rawDate || !hall) return;

    let targetFile = null;

    if (currentScope === 'hall_all') {
        targetFile = allParsedFiles.find(f => f.isHallAll && f.date === rawDate && f.hall === hall);
    } else {
        const machine    = machineSelect.value;
        const reportType = document.querySelector('input[name="reportType"]:checked').value;
        if (!machine) return;

        targetFile = allParsedFiles.find(f => 
            !f.isHallAll && 
            f.date === rawDate && 
            f.hall === hall && 
            f.machine === machine && 
            f.reportType === reportType
        );
    }

    if (!targetFile) {
        statusMsg.textContent = '該当するレポートファイルが見つかりません';
        return;
    }

    statusMsg.textContent = '読み込み中...';
    try {
        const mdText = await fetchDriveFileText(targetFile.id);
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
