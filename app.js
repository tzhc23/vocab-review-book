(() => {
  'use strict';

  const VIEW_META = {
    today: { title: '今日录入', eyebrow: 'DAILY NOTES' },
    library: { title: '单词库', eyebrow: 'YOUR COLLECTION' },
    reading: { title: '理解文章', eyebrow: 'DEEP READING' },
    essays: { title: '每日作文', eyebrow: 'CET-4 WRITING' },
    review: { title: '期末冲刺', eyebrow: 'FINAL SPRINT' },
  };
  const STATUS_LABEL = { new: '新词', learning: '学习中', mastered: '已掌握' };
  const FORM_POS_LABEL = { noun: '名词', verb: '动词', adjective: '形容词' };
  const RATING_TEXT = { again: '忘记了', hard: '有点模糊', good: '记得清楚', easy: '脱口而出' };

  const state = {
    authRequired: false,
    currentView: 'today',
    stats: null,
    todayWords: [],
    libraryWords: [],
    wordCache: new Map(),
    libraryLoaded: false,
    libraryRequestSeq: 0,
    libraryDebounce: null,
    filters: { q: '', status: 'all', date: '', sort: 'newest' },
    lookupPending: new Set(),
    lookupProgress: null,
    enrichScanning: false,
    enrichResult: { successCount: 0, failed: [], message: '', kind: '' },
    addInFlight: false,
    modalWordId: null,
    modalWord: null,
    confirmAction: null,
    currentAudio: null,
    reviewMode: 'due',
    reviewRequestSeq: 0,
    reviewQueue: [],
    reviewIndex: 0,
    reviewRevealed: false,
    reviewLoading: false,
    reviewLoaded: false,
    reviewBusy: false,
    reviewSession: { answered: 0, again: 0, uniqueIds: new Set() },
    lastReviewAutoplayKey: '',
    reviewAutoplayHintShown: false,
    spellingChecked: false,
    spellingCorrect: null,
    spellingAnswer: '',
    spellingHint: false,
    reading: {
      analysis: null,
      busy: false,
      tab: 'structure',
      error: '',
      history: [],
      activeId: null,
      historyLoaded: false,
      cloudLoaded: false,
      cloudAvailable: null,
      saveState: 'unsaved',
    },
    essays: {
      initialized: false,
      list: [],
      current: null,
      editorDate: todayString(),
      listLoading: false,
      listSeq: 0,
      loadSeq: 0,
      busy: false,
      dirty: false,
      reportTab: 'overview',
      modelDraft: null,
      modelEssay: null,
      originalTranslation: '',
      originalTranslationSource: '',
      originalTranslationBusy: false,
      originalTranslationError: '',
    },
    loginBusy: false,
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const APP_BASE_PATH = (() => {
    const current = window.location.pathname;
    return current.endsWith('/') ? current : current.slice(0, current.lastIndexOf('/') + 1);
  })();
  const API_BASE = String(window.VOCAB_API_BASE || '').replace(/\/+$/, '');
  const SESSION_TOKEN_KEY = 'vocab_session_token';
  const getSessionToken = () => { try { return localStorage.getItem(SESSION_TOKEN_KEY) || ''; } catch { return ''; } };
  const setSessionToken = (value) => { try { if (value) localStorage.setItem(SESSION_TOKEN_KEY, value); else localStorage.removeItem(SESSION_TOKEN_KEY); } catch { /* ignore */ } };
  const appUrl = (path) => {
    const value = String(path);
    if (!value.startsWith('/api/')) return value;
    return API_BASE ? `${API_BASE}${value}` : `${APP_BASE_PATH}${value.slice(1)}`;
  };

  function icon(name, extraClass = '') {
    return `<svg class="icon ${extraClass}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
  }

  function safeUrl(value) {
    if (!value) return '';
    try {
      const url = new URL(String(value), window.location.origin);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  }

  function youdaoAudioUrl(word, type = 2) {
    return `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(String(word || '').trim())}&type=${type}`;
  }

  function todayString() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function parseDay(day) {
    const [year, month, date] = String(day).split('-').map(Number);
    return new Date(year, month - 1, date);
  }

  function weekdayName(day) {
    return ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][parseDay(day).getDay()];
  }

  function formatMonthDay(day) {
    const date = parseDay(day);
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function relativeDay(day) {
    const diff = Math.round((parseDay(todayString()) - parseDay(day)) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff === -1) return '明天';
    return weekdayName(day);
  }

  function formatFullDate(day) {
    const date = parseDay(day);
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${weekdayName(day)}`;
  }

  function formatGroupTitle(day) {
    const relative = relativeDay(day);
    const date = parseDay(day);
    if (relative === '今天' || relative === '昨天') {
      return `${relative} · ${date.getMonth() + 1}月${date.getDate()}日 ${weekdayName(day)}`;
    }
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 · ${weekdayName(day)}`;
  }

  class AuthError extends Error {}

  async function api(path, options = {}) {
    const method = options.method || 'GET';
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    const sessionToken = getSessionToken();
    if (sessionToken) headers['X-Vocab-Session'] = sessionToken;
    const request = { method, credentials: 'same-origin', headers };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      request.body = JSON.stringify(options.body);
    }
    let response;
    try {
      response = await fetch(appUrl(path), request);
    } catch {
      throw new Error('网络连接失败，请检查网络后重试');
    }
    const contentType = response.headers.get('content-type') || '';
    let data = null;
    if (contentType.includes('application/json')) {
      data = await response.json().catch(() => null);
    } else {
      data = await response.text().catch(() => '');
    }
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      setSessionToken('');
      showLogin();
      throw new AuthError(data?.error || '登录已失效，请重新输入密码');
    }
    if (!response.ok) {
      const requestError = new Error((data && data.error) || `请求失败（${response.status}）`);
      requestError.status = response.status;
      requestError.code = data && data.code;
      throw requestError;
    }
    return data;
  }

  function toast(message, type = 'info', timeout = 4200) {
    const container = $('#toastContainer');
    const node = document.createElement('div');
    node.className = `toast ${type}`;
    const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'info' : type === 'warning' ? 'info' : 'info';
    node.innerHTML = `${icon(iconName)}<span>${esc(message)}</span>`;
    container.appendChild(node);
    window.setTimeout(() => {
      node.classList.add('leaving');
      window.setTimeout(() => node.remove(), 220);
    }, timeout);
  }

  function showLogin() {
    if (state.currentAudio) {
      state.currentAudio.pause();
      state.currentAudio = null;
    }
    $('#app').classList.add('hidden');
    $('#loginScreen').classList.remove('hidden');
    $('#loginError').classList.add('hidden');
    window.setTimeout(() => $('#loginPassword')?.focus(), 60);
  }

  async function init() {
    bindEvents();
    updateWordCount();
    try {
      const status = await api('/api/auth/status');
      state.authRequired = Boolean(status.authRequired);
      if (state.authRequired && !status.authenticated) {
        showLogin();
        return;
      }
      await enterApp();
    } catch (error) {
      showLogin();
      if (!(error instanceof AuthError)) {
        const box = $('#loginError');
        box.textContent = error.message || '无法连接到服务器';
        box.classList.remove('hidden');
      }
    }
  }

  async function enterApp() {
    $('#loginScreen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#logoutBtn').classList.toggle('hidden', !state.authRequired);
    const today = todayString();
    $('#todayLabel').textContent = formatFullDate(today);
    $('#entryDate').value = today;
    switchView('today', { skipLoad: true });
    updateWordCount();
    await Promise.allSettled([loadStats(), loadTodayWords()]);
  }

  async function handleLogin(event) {
    event.preventDefault();
    if (state.loginBusy) return;
    const input = $('#loginPassword');
    const errorBox = $('#loginError');
    const button = $('#loginSubmitBtn');
    const password = input.value;
    if (!password) {
      errorBox.textContent = '请输入访问密码';
      errorBox.classList.remove('hidden');
      input.focus();
      return;
    }
    state.loginBusy = true;
    button.disabled = true;
    errorBox.classList.add('hidden');
    try {
      const loginResult = await api('/api/auth/login', { method: 'POST', body: { password } });
      setSessionToken(loginResult?.token || '');
      input.value = '';
      state.loginBusy = false;
      button.disabled = false;
      await enterApp();
    } catch (error) {
      errorBox.textContent = error.message || '登录失败';
      errorBox.classList.remove('hidden');
      state.loginBusy = false;
      button.disabled = false;
      input.select();
    }
  }

  async function handleLogout() {
    try {
      const token = getSessionToken();
      await fetch(appUrl('/api/auth/logout'), { method: 'POST', headers: token ? { 'X-Vocab-Session': token } : {} });
    } catch {
      // The local UI still returns to the login screen if the network is down.
    }
    setSessionToken('');
    state.stats = null;
    state.todayWords = [];
    state.libraryWords = [];
    state.libraryLoaded = false;
    state.reviewLoaded = false;
    state.reviewQueue = [];
    state.wordCache = new Map();
    state.lookupPending.clear();
    state.lookupProgress = null;
    state.enrichScanning = false;
    state.enrichResult = { successCount: 0, failed: [], message: '', kind: '' };
    state.modalWordId = null;
    state.modalWord = null;
    state.reading = { analysis: null, busy: false, tab: 'structure', error: '', history: [], activeId: null, historyLoaded: false, cloudLoaded: false, cloudAvailable: null, saveState: 'unsaved' };
    state.essays = {
      initialized: false, list: [], current: null, editorDate: todayString(),
      listLoading: false, listSeq: 0, loadSeq: 0, busy: false, dirty: false, reportTab: 'overview', modelDraft: null, modelEssay: null,
      originalTranslation: '', originalTranslationSource: '', originalTranslationBusy: false, originalTranslationError: '',
    };
    state.spellingChecked = false; state.spellingCorrect = null; state.spellingAnswer = ''; state.spellingHint = false;
    $('#wordModal').classList.add('hidden');
    $('#confirmModal').classList.add('hidden');
    document.body.style.overflow = '';
    showLogin();
  }

  function switchView(view, options = {}) {
    if (!VIEW_META[view]) return;
    state.currentView = view;
    $$('.view').forEach((panel) => panel.classList.toggle('active', panel.dataset.viewPanel === view));
    $$('.nav-item, .mobile-nav-item').forEach((item) => item.classList.toggle('active', item.dataset.view === view));
    $('#pageTitle').textContent = VIEW_META[view].title;
    $('#pageEyebrow').textContent = VIEW_META[view].eyebrow;
    if (!options.skipLoad) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      if (view === 'library') {
        loadLibrary();
      } else if (view === 'reading') {
        ensureReadingHistoryLoaded();
        loadReadingHistoryFromCloud();
        updateReadingWordCount();
        renderReadingReport();
        renderReadingHistory();
      } else if (view === 'essays') {
        if (!state.essays.initialized) {
          initializeEssays();
        } else {
          loadEssayList();
          renderEssayMiniStats();
          loadStats();
        }
      } else if (view === 'review') {
        const inProgress = state.reviewLoaded && state.reviewQueue.length > 0 && state.reviewIndex < state.reviewQueue.length;
        if (!inProgress && !state.reviewLoading) loadReviewQueue(state.reviewMode);
      } else {
        loadStats();
        loadTodayWords();
      }
    }
  }

  async function loadStats() {
    try {
      const stats = await api(`/api/stats?today=${encodeURIComponent(todayString())}`);
      state.stats = stats;
      renderStats();
      renderHistory();
      populateDateSelect();
    } catch (error) {
      if (!(error instanceof AuthError)) console.error(error);
    }
  }

  function renderStats() {
    const stats = state.stats;
    if (!stats) return;
    $('#statTotal').textContent = stats.total;
    $('#statToday').textContent = stats.todayCount;
    $('#statDue').textContent = stats.dueCount;
    $('#statMastered').textContent = stats.masteredCount;
    $('#statTotalHint').textContent = stats.total
      ? `新词 ${stats.newCount} · 学习中 ${stats.learningCount}`
      : '从今天开始积累';
    $('#statTodayHint').textContent = stats.reviewedToday
      ? `今天已完成 ${stats.reviewedToday} 次回忆`
      : '每天收一点，记得更牢';
    $('#statDueHint').textContent = stats.dueCount ? '点击开始期末冲刺' : '今天没有到期词，真棒';
    const rate = stats.total ? Math.round((stats.masteredCount / stats.total) * 100) : 0;
    $('#statMasteredHint').textContent = stats.total ? `词库掌握率 ${rate}%` : '熟练复习满 3 轮';

    const badge = $('#sideDueBadge');
    badge.textContent = stats.dueCount > 99 ? '99+' : String(stats.dueCount);
    badge.classList.toggle('hidden', stats.dueCount === 0);
    const mobileDot = $('#mobileDueDot');
    mobileDot.textContent = stats.dueCount > 99 ? '99+' : String(stats.dueCount);
    mobileDot.classList.toggle('hidden', stats.dueCount === 0);
    $('#tipDueCount').textContent = stats.dueCount;
    renderEssayMiniStats();
  }

  function renderHistory() {
    const container = $('#historyList');
    const stats = state.stats;
    if (!stats) return;
    $('#streakBadge').innerHTML = `${icon('flame')}<b>${stats.streak || 0}</b> 天`;
    const dates = stats.dailyCounts || [];
    if (!dates.length) {
      container.innerHTML = '<div class="history-empty">还没有收词记录。<br>今天的单词会出现在这里。</div>';
      return;
    }
    container.innerHTML = dates.slice(0, 10).map((item) => {
      const active = state.filters.date === item.date && state.currentView === 'library';
      return `<button class="history-item ${active ? 'active' : ''}" type="button" data-history-date="${esc(item.date)}" title="查看 ${esc(formatFullDate(item.date))} 的词">
        <span class="history-date"><strong>${esc(formatMonthDay(item.date))}</strong><small>${esc(relativeDay(item.date))}</small></span>
        <span class="history-count">${Number(item.count) || 0}</span>
      </button>`;
    }).join('');
  }

  function populateDateSelect() {
    const select = $('#libraryDate');
    const current = state.filters.date;
    const dates = (state.stats?.dailyCounts || []);
    select.innerHTML = '<option value="">全部日期</option>' + dates.map((item) =>
      `<option value="${esc(item.date)}">${esc(formatMonthDay(item.date))} · ${Number(item.count) || 0} 词</option>`
    ).join('');
    if (current && dates.some((item) => item.date === current)) {
      select.value = current;
    } else if (current) {
      const option = document.createElement('option');
      option.value = current;
      option.textContent = formatMonthDay(current);
      select.appendChild(option);
      select.value = current;
    } else {
      select.value = '';
    }
  }

  function updateWordCount() {
    const input = $('#wordInput');
    if (!input) return;
    const tokens = splitInputTokens(input.value);
    const valid = tokens.filter((token) => isValidInputWord(token));
    $('#wordCountHint').textContent = `${valid.length} 个`;
  }

  function splitInputTokens(text) {
    return String(text || '').split(/[,，;；\r\n]+/).map((item) => item.trim()).filter(Boolean);
  }

  function isValidInputWord(raw) {
    const text = String(raw || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').replace(/^[ -]+|[ -]+$/g, '');
    return /^[A-Za-z][A-Za-z' -]{0,63}$/.test(text);
  }

  function setAddLoading(loading) {
    state.addInFlight = loading;
    const button = $('#addWordsBtn');
    button.disabled = loading;
    $('#addWordsBtnText').textContent = loading ? '正在处理…' : '收进复习册';
  }

  function updateLookupProgressUI() {
    const box = $('#lookupProgress');
    const progress = state.lookupProgress;
    if (box) {
      if (!progress) {
        box.classList.add('hidden');
      } else {
        box.classList.remove('hidden');
        const prefix = `已处理 ${progress.done}/${progress.total}`;
        $('#lookupProgressText').textContent = progress.current
          ? `${prefix} · 正在查询「${progress.current}」`
          : prefix;
      }
    }
    renderEnrichStatus();
    updateEnrichButton();
  }

  async function handleAddSubmit(event) {
    event.preventDefault();
    if (state.addInFlight) return;
    const input = $('#wordInput');
    const rawText = input.value.trim();
    const tokens = splitInputTokens(rawText).filter(isValidInputWord);
    if (!rawText) {
      toast('先输入今天想收的单词吧', 'info');
      input.focus();
      return;
    }
    if (!tokens.length) {
      toast('没有识别到有效的英文单词，请检查输入内容', 'error');
      input.focus();
      return;
    }
    if (tokens.length > 100) {
      toast('一次最多录入 100 个单词，请分批提交', 'error');
      return;
    }
    const entryDate = $('#entryDate').value || todayString();
    const shouldFetch = $('#fetchAfterAdd').checked;
    setAddLoading(true);
    try {
      const result = await api('/api/words', {
        method: 'POST',
        body: { text: rawText, entryDate, today: todayString() },
      });
      input.value = '';
      updateWordCount();
      if (result.duplicates?.length) {
        const names = result.duplicates.slice(0, 4).map((item) => `${item.word}（${formatMonthDay(item.entryDate)}）`).join('、');
        const suffix = result.duplicates.length > 4 ? ' 等' : '';
        toast(`已跳过 ${result.duplicates.length} 个重复词：${names}${suffix}`, 'warning', 5600);
      }
      if (result.invalid?.length) {
        toast(`已忽略无法识别的内容：${result.invalid.slice(0, 3).join('、')}`, 'warning', 5000);
      }
      if (result.words?.length) {
        toast(`已把 ${result.words.length} 个新词收进复习册`, 'success');
      }
      await loadStats();
      if (entryDate === todayString()) {
        await loadTodayWords({ silent: true });
      }
      if (result.words?.length && shouldFetch) {
        $('#addWordsBtnText').textContent = '正在联网补全…';
        const batchResult = await lookupBatch(result.words);
        if (batchResult?.busy) {
          toast('新词已保存；当前已有补全任务在运行，稍后可在单词库点击“一键联网补全”继续处理', 'info', 6200);
        }
      }
      if (state.libraryLoaded) await loadLibrary({ silent: true });
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message || '录入失败，请稍后重试', 'error', 5200);
    } finally {
      setAddLoading(false);
      updateLookupProgressUI();
    }
  }

  function upsertWord(word) {
    if (!word || !word.id) return;
    state.wordCache.set(word.id, word);
    for (const listName of ['todayWords', 'libraryWords', 'reviewQueue']) {
      const list = state[listName];
      if (!Array.isArray(list)) continue;
      const index = list.findIndex((item) => item.id === word.id);
      if (index >= 0) list[index] = { ...list[index], ...word };
    }
    if (state.modalWordId === word.id) state.modalWord = { ...word };
  }

  function findWord(wordId) {
    const id = Number(wordId);
    if (state.wordCache.has(id)) return state.wordCache.get(id);
    for (const list of [state.todayWords, state.libraryWords, state.reviewQueue]) {
      const found = list.find((item) => item.id === id);
      if (found) return found;
    }
    return null;
  }

  function removeWordFromCache(wordId) {
    const id = Number(wordId);
    state.wordCache.delete(id);
    for (const listName of ['todayWords', 'libraryWords', 'reviewQueue']) {
      state[listName] = state[listName].filter((item) => item.id !== id);
    }
  }

  async function performLookup(wordId) {
    const updated = await api(`/api/words/${wordId}/lookup?today=${encodeURIComponent(todayString())}`, { method: 'POST', body: {} });
    upsertWord(updated);
    return updated;
  }

  function renderLookupDependentViews() {
    if (state.currentView === 'today') renderTodayWords();
    if (state.currentView === 'library' && state.libraryLoaded) renderLibrary();
    if (state.modalWordId && state.modalWord) renderWordModal(state.modalWord);
  }

  function wordNeedsEnrichment(word) {
    if (!word || !word.id) return false;
    if (!getChineseMeanings(word).length) return true;
    const customExamples = Array.isArray(word.customExamples) ? word.customExamples : [];
    const dictionaryExamples = Array.isArray(word.dictionary?.examples) ? word.dictionary.examples : [];
    if (![...customExamples, ...dictionaryExamples].some((item) => String(item?.en || '').trim())) return true;
    const meanings = Array.isArray(word.dictionary?.meanings) ? word.dictionary.meanings : [];
    const chineseMeanings = Array.isArray(word.dictionary?.chineseMeanings) ? word.dictionary.chineseMeanings : [];
    if (!meanings.length && !chineseMeanings.length && !String(word.meaning || word.translation || '').trim()) return true;
    return false;
  }

  function renderEnrichStatus() {
    const box = $('#libraryEnrichBox');
    if (!box) return;
    const text = $('#libraryEnrichText');
    const spinner = $('#libraryEnrichSpinner');
    const retry = $('#retryEnrichFailedBtn');
    const progress = state.lookupProgress;
    const result = state.enrichResult;
    box.classList.remove('is-success', 'is-warning');
    if (progress) {
      box.classList.remove('hidden');
      spinner?.classList.remove('hidden');
      retry?.classList.add('hidden');
      const current = progress.current ? ` · 正在查询「${progress.current}」` : '';
      text.textContent = `一键联网补全 ${progress.done}/${progress.total}${current}`;
      return;
    }
    if (state.enrichScanning) {
      box.classList.remove('hidden');
      spinner?.classList.remove('hidden');
      retry?.classList.add('hidden');
      text.textContent = '正在检查词库中尚未完整的词条…';
      return;
    }
    if (result?.message) {
      box.classList.remove('hidden');
      spinner?.classList.add('hidden');
      box.classList.add(result.kind === 'warning' ? 'is-warning' : 'is-success');
      retry?.classList.toggle('hidden', !(result.failed || []).length);
      text.textContent = result.message;
      return;
    }
    box.classList.add('hidden');
  }

  function updateEnrichButton() {
    const button = $('#enrichAllBtn');
    if (!button) return;
    const progress = state.lookupProgress;
    const busy = Boolean(progress || state.enrichScanning);
    button.disabled = busy;
    button.setAttribute('aria-busy', busy ? 'true' : 'false');
    const label = $('#enrichAllBtnText');
    if (label) label.textContent = progress ? `联网补全 ${progress.done}/${progress.total}` : (state.enrichScanning ? '正在扫描词库…' : '一键联网补全');
  }

  async function lookupBatch(words, options = {}) {
    if (state.lookupProgress) {
      return { busy: true, total: 0, succeeded: 0, failed: [], authFailed: false };
    }
    const seen = new Set();
    const targets = [];
    for (const word of words || []) {
      if (!word || !word.id || seen.has(word.id) || !wordNeedsEnrichment(word)) continue;
      seen.add(word.id);
      targets.push(word);
    }
    if (!targets.length) {
      return { busy: false, total: 0, succeeded: 0, failed: [], authFailed: false };
    }
    state.enrichResult = { successCount: 0, failed: [], message: '', kind: '' };
    state.lookupProgress = { total: targets.length, done: 0, current: targets[0].word };
    targets.forEach((word) => state.lookupPending.add(word.id));
    renderLookupDependentViews();
    updateLookupProgressUI();

    const failedTargets = [];
    const processedIds = new Set();
    let successCount = 0;
    let authFailed = false;
    let nextIndex = 0;
    const worker = async () => {
      while (!authFailed) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= targets.length) return;
        const target = targets[index];
        state.lookupProgress.current = target.word;
        updateLookupProgressUI();
        try {
          const updated = await performLookup(target.id);
          processedIds.add(target.id);
          if (!wordNeedsEnrichment(updated)) {
            successCount += 1;
          } else {
            failedTargets.push({ ...target, ...updated });
          }
        } catch (error) {
          processedIds.add(target.id);
          failedTargets.push(target);
          if (error instanceof AuthError) {
            authFailed = true;
            return;
          }
        } finally {
          state.lookupPending.delete(target.id);
          state.lookupProgress.done += 1;
          updateLookupProgressUI();
          renderLookupDependentViews();
        }
      }
    };
    const workerCount = 1; // keep cloud snapshot writes sequential on serverless hosting
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    if (authFailed) {
      targets.forEach((word) => {
        if (!processedIds.has(word.id)) failedTargets.push(word);
      });
    }
    targets.forEach((word) => state.lookupPending.delete(word.id));
    const succeeded = successCount;
    const failed = failedTargets;
    state.lookupProgress = null;

    if (authFailed) {
      state.enrichResult = {
        successCount: succeeded,
        failed,
        message: '登录已失效，重新登录后可点击“重试失败项”继续补全',
        kind: 'warning',
      };
    } else if (failed.length === 0) {
      state.enrichResult = {
        successCount: succeeded,
        failed: [],
        message: `已补全 ${succeeded} 个词：释义、发音、例句和词形已更新`,
        kind: 'success',
      };
    } else if (succeeded > 0) {
      state.enrichResult = {
        successCount: succeeded,
        failed,
        message: `已补全 ${succeeded} 个词，${failed.length} 个暂未完整收录，可点击“重试失败项”继续`,
        kind: 'warning',
      };
    } else {
      state.enrichResult = {
        successCount: 0,
        failed,
        message: '在线词典暂时不可用，未完整收录的词条已保留，可稍后点击“重试失败项”',
        kind: 'warning',
      };
    }
    updateLookupProgressUI();
    renderLookupDependentViews();
    if (!options.silent && !authFailed) {
      toast(state.enrichResult.message, failed.length ? 'warning' : 'success', failed.length ? 6200 : 4200);
    }
    return { busy: false, total: targets.length, succeeded, failed, authFailed };
  }

  async function enrichAllWords() {
    if (state.lookupProgress || state.enrichScanning) return;
    state.enrichScanning = true;
    state.enrichResult = { successCount: 0, failed: [], message: '', kind: '' };
    updateLookupProgressUI();
    try {
      const params = new URLSearchParams({ today: todayString(), sort: 'oldest', limit: '1000' });
      const data = await api(`/api/words?${params.toString()}`);
      const allWords = data.words || [];
      allWords.forEach((word) => state.wordCache.set(word.id, word));
      const targets = allWords.filter(wordNeedsEnrichment);
      if (!targets.length) {
        state.enrichScanning = false;
        state.enrichResult = {
          successCount: 0,
          failed: [],
          message: allWords.length ? `已检查 ${allWords.length} 个词，词库内容都已完整` : '词库还是空的，先录入一个单词吧',
          kind: 'success',
        };
        updateLookupProgressUI();
        toast(state.enrichResult.message, allWords.length ? 'success' : 'info', 4200);
        return;
      }
      state.enrichScanning = false;
      toast(`找到 ${targets.length} 个未完整词条，正在逐个联网补全；请保持页面打开`, 'info', 5200);
      await lookupBatch(targets);
    } catch (error) {
      state.enrichScanning = false;
      if (!(error instanceof AuthError)) toast(error.message || '读取词库失败，请稍后重试', 'error', 5200);
    } finally {
      state.enrichScanning = false;
      updateLookupProgressUI();
    }
  }

  async function retryFailedEnrichment() {
    if (state.lookupProgress || state.enrichScanning) return;
    const failed = state.enrichResult?.failed || [];
    if (!failed.length) return;
    const targets = failed.map((word) => findWord(word.id) || word).filter(wordNeedsEnrichment);
    if (!targets.length) {
      state.enrichResult = { successCount: 0, failed: [], message: '失败项已经补全完整', kind: 'success' };
      updateLookupProgressUI();
      renderLookupDependentViews();
      return;
    }
    await lookupBatch(targets);
  }

  async function refreshWordLookup(wordId) {
    const id = Number(wordId);
    if (state.lookupProgress || state.enrichScanning) {
      toast('一键补全正在进行，请稍后再刷新单个词条', 'info', 4200);
      return;
    }
    if (state.lookupPending.has(id)) return;
    state.lookupPending.add(id);
    if (state.modalWordId === id) {
      state.modalWord = findWord(id);
      if (state.modalWord) renderWordModal(state.modalWord);
    }
    renderTodayWords();
    if (state.currentView === 'library' && state.libraryLoaded) renderLibrary();
    try {
      const updated = await performLookup(id);
      if (updated.lookupStatus === 'ok') {
        toast(`「${updated.word}」已联网补全`, 'success');
      } else if (updated.lookupStatus === 'partial') {
        toast(`「${updated.word}」已补全部分内容，词典暂未收录完整释义`, 'warning', 5000);
      } else {
        toast(`暂时没有查到「${updated.word}」的完整信息，可稍后再试`, 'warning', 5000);
      }
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message || '在线查询失败，请稍后重试', 'error', 5000);
    } finally {
      state.lookupPending.delete(id);
      if (state.modalWordId === id) {
        const current = findWord(id);
        state.modalWord = current;
        if (current) renderWordModal(current);
      }
      if (state.currentView === 'today') renderTodayWords();
      if (state.currentView === 'library' && state.libraryLoaded) renderLibrary();
    }
  }

  function lookupBadge(word, showOk = false) {
    if (state.lookupPending.has(word.id)) {
      return '<span class="badge badge-pending"><i class="pulse-dot"></i>补全中</span>';
    }
    switch (word.lookupStatus) {
      case 'ok':
        return showOk ? `<span class="badge badge-ok">${icon('check')}已补全</span>` : '';
      case 'partial':
        return '<span class="badge badge-warning">部分补全</span>';
      case 'not_found':
        return '<span class="badge badge-warning">词典未收录</span>';
      case 'error':
        return '<span class="badge badge-error">补全失败</span>';
      case 'pending':
        return '<span class="badge badge-pending">待补全</span>';
      default:
        return '';
    }
  }

  function statusBadge(word) {
    const status = word.mastery >= 3 ? 'mastered' : word.mastery >= 1 ? 'learning' : 'new';
    return `<span class="badge badge-${status}">${STATUS_LABEL[status]}</span>`;
  }

  function displayMeaning(word) {
    return String(word.meaning || '').trim() || String(word.translation || '').trim();
  }

  function getChineseMeanings(word) {
    const items = [];
    const add = (raw) => {
      for (const part of String(raw || '').split(/[；;]/)) {
        const value = part.trim();
        if (value && /[\u3400-\u9fff]/.test(value) && !items.some((item) => item.toLowerCase() === value.toLowerCase())) items.push(value);
      }
    };
    add(word.meaning);
    add(word.translation);
    for (const item of (word.dictionary?.chineseMeanings || []).slice(0, 3)) add(item);
    if (items.length < 2) {
      for (const meaning of (word.dictionary?.meanings || []).slice(0, 2)) {
        for (const definition of (meaning.definitions || []).slice(0, 1)) {
          const short = String(definition.definitionZh || "").replace(/[。.!！?？]+$/, "");
          if (short) add(short.length > 38 ? short.slice(0, 38) + "…" : short);
        }
      }
    }
    return items.slice(0, 3);
  }

  function richChineseSummary(word, limit = 140) {
    const items = getChineseMeanings(word);
    const text = items.slice(0, 3).join('；');
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
  }

  function firstDefinition(word) {
    const meanings = word.dictionary?.meanings || [];
    for (const meaning of meanings) {
      const first = meaning.definitions?.[0]?.definition;
      if (first) return first;
    }
    return '';
  }

  function getAllForms(word) {
    const result = [];
    const seen = new Set();
    const add = (raw) => {
      for (const piece of String(raw || '').split('/')) {
        const value = piece.trim();
        if (value && !seen.has(value.toLowerCase())) {
          seen.add(value.toLowerCase());
          result.push(value);
        }
      }
    };
    for (const groups of Object.values(word.forms || {})) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        const values = Array.isArray(group?.values) ? group.values : [group?.values];
        values.forEach(add);
      }
    }
    String(word.formsExtra || '').split(/[,，;；/]+/).forEach(add);
    return result;
  }

  function renderAudioButtons(word) {
    const audios = [];
    const seenUrls = new Set();
    const seenLabels = new Set();
    const add = (label, rawUrl) => {
      const url = safeUrl(rawUrl);
      if (!url || seenUrls.has(url) || seenLabels.has(label)) return;
      seenUrls.add(url);
      seenLabels.add(label);
      audios.push({ label, url });
    };
    add('美音', youdaoAudioUrl(word.word, 2));
    add('英音', youdaoAudioUrl(word.word, 1));
    for (const item of word.dictionary?.audios || []) {
      const label = /美音|美式/.test(item?.label || '') ? '美音' : /英音|英式/.test(item?.label || '') ? '英音' : (item?.label || '发音');
      add(label, item?.url);
    }
    if (!audios.length && word.audioUrl) add('发音', word.audioUrl);
    if (!audios.length) {
      return `<button class="audio-pill" type="button" data-action="speak" data-word-id="${word.id}">${icon('volume')}语音朗读</button>`;
    }
    return audios.slice(0, 4).map((audio) =>
      `<button class="audio-pill" type="button" data-action="speak" data-word-id="${word.id}" data-audio-url="${esc(audio.url)}">${icon('volume')}${esc(audio.label)}</button>`
    ).join('');
  }

  function renderEmptyState({ iconName = 'book', title, text, buttonText, action = '', view = '' }) {
    const actionAttr = action ? `data-action="${esc(action)}"` : '';
    const viewAttr = view ? `data-view="${esc(view)}"` : '';
    return `<div class="empty-state">
      <div class="empty-illustration">${icon(iconName)}</div>
      <h3>${esc(title)}</h3>
      <p>${esc(text)}</p>
      ${buttonText ? `<button class="btn btn-primary" type="button" ${actionAttr} ${viewAttr}>${esc(buttonText)} ${icon('arrow')}</button>` : ''}
    </div>`;
  }

  function renderTodaySkeleton() {
    $('#todayWords').innerHTML = '<div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div><div class="skeleton skeleton-row"></div>';
    $('#todayListCount').textContent = '加载中';
  }

  async function loadTodayWords(options = {}) {
    if (!options.silent) renderTodaySkeleton();
    try {
      const data = await api(`/api/words?date=${encodeURIComponent(todayString())}&sort=newest&today=${encodeURIComponent(todayString())}`);
      state.todayWords = data.words || [];
      state.todayWords.forEach((word) => state.wordCache.set(word.id, word));
      renderTodayWords();
    } catch (error) {
      if (!(error instanceof AuthError)) {
        console.error(error);
        $('#todayWords').innerHTML = renderEmptyState({
          iconName: 'info', title: '暂时没能加载今天的词', text: error.message || '请稍后重试。', buttonText: '重新加载', action: 'reload-today',
        });
      }
    }
  }

  function renderTodayWords() {
    const container = $('#todayWords');
    const words = state.todayWords;
    $('#todayListCount').textContent = `${words.length} 个`;
    $('#todayListSubtitle').textContent = words.length
      ? '点开任意词条，可以看完整释义、例句和变形。'
      : '今天还没有收词，从左边开始吧。';
    if (!words.length) {
      container.innerHTML = renderEmptyState({
        iconName: 'book',
        title: '今天的词笺还是空白',
        text: '在左侧输入今天遇到的单词，保存后会自动补全音标、发音、例句和常见变形。',
        buttonText: '开始输入',
        action: 'focus-input',
      });
      return;
    }
    container.innerHTML = words.map(renderWordRow).join('');
  }

  function renderWordRow(word) {
    const forms = getAllForms(word);
    const meaning = richChineseSummary(word);
    const preview = meaning || firstDefinition(word) || '等待联网补全中文释义与例句…';
    const formChips = forms.slice(0, 3).map((form) => `<span class="form-chip">${esc(form)}</span>`).join('');
    const moreForms = forms.length > 3 ? `<span class="form-chip form-chip-more">+${forms.length - 3}</span>` : '';
    const placeholderClass = meaning ? '' : 'placeholder';
    return `<article class="word-row" data-word-id="${word.id}">
      <div class="word-row-main">
        <button class="sound-button" type="button" data-action="speak" data-word-id="${word.id}" aria-label="播放 ${esc(word.word)} 的发音" title="播放发音">${icon('volume')}</button>
        <div class="word-row-title">
          <h3>${esc(word.word)}</h3>
          <div class="word-phonetic">${esc(word.phonetic || '音标待补全')}</div>
        </div>
      </div>
      <div class="word-row-actions">
        ${lookupBadge(word)}
        <button class="row-open-btn" type="button" data-action="open-word" data-word-id="${word.id}" aria-label="查看 ${esc(word.word)} 的详情" title="查看详情">${icon('chevron')}</button>
      </div>
      <div class="word-row-content">
        <p class="word-meaning ${placeholderClass}">${esc(preview)}</p>
        <div class="word-row-footer">
          ${statusBadge(word)}
          ${word.isDue ? '<span class="badge badge-due">待复习</span>' : ''}
          ${formChips}${moreForms}
        </div>
      </div>
    </article>`;
  }

  function renderLibrarySkeleton() {
    $('#libraryGroups').innerHTML = `<div class="word-grid">${Array.from({ length: 6 }, () => '<div class="skeleton" style="height:235px;border-radius:19px"></div>').join('')}</div>`;
  }

  async function loadLibrary(options = {}) {
    state.libraryLoaded = true;
    const sequence = ++state.libraryRequestSeq;
    if (!options.silent) renderLibrarySkeleton();
    const params = new URLSearchParams({
      today: todayString(),
      q: state.filters.q,
      status: state.filters.status,
      sort: state.filters.sort,
      limit: '1000',
    });
    if (state.filters.date) params.set('date', state.filters.date);
    try {
      const data = await api(`/api/words?${params.toString()}`);
      if (sequence !== state.libraryRequestSeq) return;
      state.libraryWords = data.words || [];
      state.libraryWords.forEach((word) => state.wordCache.set(word.id, word));
      renderLibrary();
    } catch (error) {
      if (sequence !== state.libraryRequestSeq || error instanceof AuthError) return;
      console.error(error);
      $('#libraryGroups').innerHTML = renderEmptyState({
        iconName: 'info', title: '暂时没能加载词库', text: error.message || '请稍后重试。', buttonText: '重新加载', action: 'reload-library',
      });
    }
  }

  function renderLibrary() {
    renderEnrichStatus();
    updateEnrichButton();
    const container = $('#libraryGroups');
    const words = state.libraryWords;
    const hasFilter = Boolean(state.filters.q || state.filters.date || state.filters.status !== 'all');
    const total = state.stats?.total ?? words.length;
    $('#librarySummary').textContent = hasFilter
      ? `当前筛选找到 ${words.length} 个词；调整条件可以继续查找。`
      : (total ? (words.length < total ? `共 ${total} 个词，当前显示前 ${words.length} 个；可用搜索或日期筛选缩小范围。` : `共 ${total} 个词，按录入日期归档，随时搜索和查看。`) : '词库还是空的，录入第一个单词后就会出现在这里。');

    if (!words.length) {
      if (hasFilter) {
        container.innerHTML = renderEmptyState({
          iconName: 'search', title: '没有找到匹配的单词', text: '换一个关键词，或清除日期、状态筛选后再试试。', buttonText: '清除全部筛选', action: 'reset-filters',
        });
      } else {
        container.innerHTML = renderEmptyState({
          iconName: 'book', title: '词库还空着', text: '每天录入几个词，期末复习时就能按日期和掌握程度快速回顾。', buttonText: '去录入第一批单词', view: 'today',
        });
      }
      return;
    }

    let groups = [];
    if (state.filters.sort === 'alpha') {
      groups = [{ title: '按字母 A–Z', words }];
    } else if (state.filters.sort === 'due') {
      groups = [{ title: '按复习优先级', words }];
    } else {
      const map = new Map();
      words.forEach((word) => {
        if (!map.has(word.entryDate)) map.set(word.entryDate, []);
        map.get(word.entryDate).push(word);
      });
      groups = Array.from(map, ([day, list]) => ({ title: formatGroupTitle(day), words: list }));
    }
    container.innerHTML = groups.map((group) => `<section class="date-group">
      <div class="date-group-head"><h3>${esc(group.title)}</h3><span>${group.words.length} 个词</span></div>
      <div class="word-grid">${group.words.map(renderWordCard).join('')}</div>
    </section>`).join('');
  }

  function renderWordCard(word) {
    const forms = getAllForms(word);
    const meaning = richChineseSummary(word, 120) || '暂无中文释义，点开词条查看或补充';
    const definition = firstDefinition(word) || '点开查看例句、词形与更多信息…';
    const formChips = forms.slice(0, 4).map((form) => `<span class="form-chip">${esc(form)}</span>`).join('');
    const more = forms.length > 4 ? `<span class="form-chip form-chip-more">+${forms.length - 4}</span>` : '';
    return `<article class="word-card">
      <div class="word-card-top">
        <div class="word-card-title-wrap">
          <button class="sound-button small" type="button" data-action="speak" data-word-id="${word.id}" aria-label="播放 ${esc(word.word)} 的发音">${icon('volume')}</button>
          <div><h3>${esc(word.word)}</h3><div class="word-phonetic">${esc(word.phonetic || '音标待补全')}</div></div>
        </div>
        ${lookupBadge(word)}
      </div>
      <p class="word-card-meaning">${esc(meaning)}</p>
      <p class="word-card-def">${esc(definition)}</p>
      ${forms.length ? `<div class="word-card-forms">${formChips}${more}</div>` : ''}
      <div class="word-card-footer">
        <div class="word-card-badges">${statusBadge(word)}${word.isDue ? '<span class="badge badge-due">待复习</span>' : ''}</div>
        <button class="card-open-btn" type="button" data-action="open-word" data-word-id="${word.id}">详情 ${icon('arrow')}</button>
      </div>
    </article>`;
  }

  function resetFilters() {
    state.filters.q = '';
    state.filters.status = 'all';
    state.filters.date = '';
    state.filters.sort = 'newest';
    $('#librarySearch').value = '';
    $('#librarySort').value = 'newest';
    $$('#statusChips .filter-chip').forEach((chip) => chip.classList.toggle('active', chip.dataset.status === 'all'));
    populateDateSelect();
    renderHistory();
    loadLibrary();
  }

  function openWordModal(wordId) {
    const id = Number(wordId);
    state.modalWordId = id;
    state.modalWord = findWord(id);
    $('#wordModal').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    if (state.modalWord) {
      renderWordModal(state.modalWord);
    } else {
      $('#modalContent').innerHTML = `<div class="modal-loading"><span class="mini-spinner"></span>&nbsp;正在打开词条…</div>`;
    }
    api(`/api/words/${id}?today=${encodeURIComponent(todayString())}`).then((word) => {
      if (state.modalWordId !== id) return;
      upsertWord(word);
      state.modalWord = word;
      renderWordModal(word);
    }).catch((error) => {
      if (error instanceof AuthError) return;
      closeWordModal();
      toast(error.message || '无法打开这个单词', 'error');
    });
  }

  function closeWordModal() {
    $('#wordModal').classList.add('hidden');
    state.modalWordId = null;
    state.modalWord = null;
    if ($('#confirmModal').classList.contains('hidden')) document.body.style.overflow = '';
  }

  function highlightSentence(sentence, word) {
    const terms = Array.from(new Set([word.word, ...getAllForms(word)]))
      .filter((term) => term && term.length > 1)
      .sort((a, b) => b.length - a.length)
      .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!terms.length) return esc(sentence);
    const regex = new RegExp(`(${terms.join('|')})`, 'gi');
    let result = '';
    let lastIndex = 0;
    let match;
    while ((match = regex.exec(sentence)) !== null) {
      result += esc(sentence.slice(lastIndex, match.index));
      result += `<mark>${esc(match[0])}</mark>`;
      lastIndex = match.index + match[0].length;
      if (match[0].length === 0) regex.lastIndex += 1;
    }
    return result + esc(sentence.slice(lastIndex));
  }

  function renderFormsDetail(word) {
    const rows = [];
    const existing = new Set();
    for (const [pos, groups] of Object.entries(word.forms || {})) {
      if (!Array.isArray(groups)) continue;
      for (const group of groups) {
        const values = (Array.isArray(group?.values) ? group.values : [group?.values])
          .map((value) => String(value || '').trim())
          .filter(Boolean);
        if (!values.length) continue;
        values.forEach((value) => existing.add(value.toLowerCase()));
        const label = `${FORM_POS_LABEL[pos] || pos} · ${group.label || '变形'}`;
        rows.push(`<div class="form-group-row">
          <span class="form-group-label">${esc(label)}</span>
          <span class="form-group-values">${values.map((value) => `<span class="form-chip">${esc(value.replace(/\//g, ' / '))}</span>`).join('')}</span>
        </div>`);
      }
    }
    const extras = String(word.formsExtra || '').split(/[,，;；/]+/).map((value) => value.trim()).filter((value) => value && !existing.has(value.toLowerCase()));
    if (extras.length) {
      rows.push(`<div class="form-group-row">
        <span class="form-group-label">补充变形</span>
        <span class="form-group-values">${extras.map((value) => `<span class="form-chip">${esc(value)}</span>`).join('')}</span>
      </div>`);
    }
    if (!rows.length) {
      return '<p class="source-note">还没有变形信息。联网补全后会自动按词性生成常见变形，也可以在左侧手动补充。</p>';
    }
    return `<div class="form-groups">${rows.join('')}</div>`;
  }

  function renderModalMeanings(word) {
    const meanings = word.dictionary?.meanings || [];
    if (!meanings.length) {
      return '<p class="source-note">暂未获取到中英释义。可以点击下方「刷新在线信息」，或使用牛津、朗文、柯林斯、韦氏等外部词典继续搜索。</p>';
    }
    return meanings.slice(0, 2).map((meaning) => {
      const definitions = (meaning.definitions || []).slice(0, 2);
      return `<div class="definition-item">
        <span class="definition-pos">${esc(meaning.partOfSpeechZh || meaning.partOfSpeech || '释义')}</span>
        ${definitions.map((item) => `<div class="definition-line">
          ${item.definitionZh ? `<p class="definition-zh">${esc(item.definitionZh)}</p>` : '<p class="definition-zh definition-missing">中文参考暂缺</p>'}
          ${item.definition ? `<p class="definition-en">${esc(item.definition)}</p>` : ''}
          ${item.example ? `<p class="definition-example">${highlightSentence(item.example, word)}</p>` : ''}
        </div>`).join('')}
      </div>`;
    }).join('');
  }

  function renderModalExamples(word) {
    const customExamples = (Array.isArray(word.customExamples) ? word.customExamples : []).map((item) => ({ ...item, source: '我的补充例句', custom: true }));
    const onlineExamples = word.dictionary?.examples || [];
    const examples = [...customExamples, ...onlineExamples];
    if (!examples.length) {
      return '<p class="source-note">暂未获取到例句。可以点击「刷新在线信息」，或用下方链接到牛津、Tatoeba、Bing 搜索更多例句，也可以在左侧手动补充。</p>';
    }
    return examples.map((example) => {
      const url = safeUrl(example.sourceUrl);
      return `<div class="example-card ${example.custom ? 'custom-example' : ''}">
        <p>${highlightSentence(example.en, word)}</p>
        ${example.zh ? `<p class="example-zh">${esc(example.zh)}</p>` : ''}
        <div class="example-source">
          <span>${esc(example.source || '在线例句')}${example.license ? ` · ${esc(example.license)}` : ''}</span>
          ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">查看原句 ${icon('link')}</a>` : ''}
        </div>
      </div>`;
    }).join('');
  }

  function renderSearchLinks(word) {
    const raw = word.word;
    const encodedQuery = encodeURIComponent(`${raw} example sentences`);
    const encodedPath = encodeURIComponent(raw);
    const encodedWord = encodeURIComponent(raw);
    const links = [
      { label: '牛津学习者词典', url: `https://www.oxfordlearnersdictionaries.com/definition/english/${encodedPath}` },
      { label: '剑桥词典', url: `https://dictionary.cambridge.org/dictionary/english-chinese-simplified/${encodedPath}` },
      { label: '朗文词典', url: `https://www.ldoceonline.com/dictionary/${encodedPath}` },
      { label: '柯林斯词典', url: `https://www.collinsdictionary.com/dictionary/english/${encodedPath}` },
      { label: '韦氏词典', url: `https://www.merriam-webster.com/dictionary/${encodedPath}` },
      { label: 'Tatoeba 例句', url: `https://tatoeba.org/en/sentences/search?query=${encodedWord}` },
      { label: 'Bing 搜索例句', url: `https://www.bing.com/search?q=${encodedQuery}` },
      { label: '有道词典', url: `https://dict.youdao.com/result?word=${encodedPath}&lang=en` },
    ];
    return `<div class="search-links">${links.map((link) =>
      `<a class="search-link" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${icon('link')}${esc(link.label)}</a>`
    ).join('')}</div>`;
  }

  function renderWordModal(word) {
    if (!word) return;
    const meanings = word.dictionary?.meanings || [];
    const synonyms = (word.dictionary?.synonyms || []).slice(0, 10);
    const antonyms = (word.dictionary?.antonyms || []).slice(0, 8);
    const sourceUrls = (word.dictionary?.sourceUrls || []).map(safeUrl).filter(Boolean);
    const pending = state.lookupPending.has(word.id);
    let notice = '';
    if (pending) {
      notice = `<div class="modal-notice"><span>${icon('refresh')} 正在联网查询释义、发音、例句与词形…</span></div>`;
    } else if (word.lookupStatus !== 'ok') {
      const message = word.lookupStatus === 'partial'
        ? '已找到部分内容，但权威释义暂未完整收录。'
        : word.lookupStatus === 'not_found'
          ? '在线词典暂未收录这个单词或短语，你可以手动补充释义。'
          : '上次联网补全没有完成，单词本身已安全保存。';
      notice = `<div class="modal-notice ${word.lookupStatus === 'error' ? 'error' : ''}">
        <span>${esc(message)}</span>
        <button class="btn btn-secondary" type="button" data-action="refresh-word" data-word-id="${word.id}">${icon('refresh')}立即刷新</button>
      </div>`;
    }

    const meta = `<span class="badge badge-pending">${icon('calendar')}${esc(formatMonthDay(word.entryDate))} 录入</span>
      ${statusBadge(word)}${word.isDue ? '<span class="badge badge-due">今日待复习</span>' : ''}${lookupBadge(word, true)}`;

    const synonymHtml = synonyms.length || antonyms.length ? `<div class="modal-section">
      <h4>近义词与反义词</h4>
      <div class="form-group-values">
        ${synonyms.map((item) => `<span class="form-chip">${esc(item)}</span>`).join('')}
        ${antonyms.map((item) => `<span class="form-chip">反 · ${esc(item)}</span>`).join('')}
      </div>
    </div>` : '';

    const sources = sourceUrls.length
      ? `<div class="source-note">释义与发音来源：${sourceUrls.map((url, index) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${index === 0 ? 'Wiktionary' : `来源 ${index + 1}`}</a>`).join('、')}。例句来源：Tatoeba（CC BY 2.0 FR）与 Free Dictionary API；中文释义参考：MyMemory（机器翻译，建议用牛津等词典核对）。在线内容仅供复习参考。</div>`
      : '<div class="source-note">释义与发音：Free Dictionary API / Wiktionary；例句：Tatoeba（CC BY 2.0 FR）；中文参考：MyMemory。在线内容仅供复习参考。</div>';

    $('#modalContent').innerHTML = `
      <div class="modal-hero">
        <div class="modal-title-row">
          <div>
            <p class="eyebrow">WORD DETAIL</p>
            <h2 id="modalWordTitle">${esc(word.word)}</h2>
          </div>
        </div>
        <div class="modal-phonetic-row">
          ${word.phonetic ? `<span class="modal-phonetic">${esc(word.phonetic)}</span>` : ''}
          ${renderAudioButtons(word)}
        </div>
        <div class="modal-meta-row">${meta}</div>
      </div>
      <div class="modal-body">
        <div class="modal-column">
          ${notice}
          <div class="modal-section">
            <h4>我的释义与笔记</h4>
            <div class="edit-field">
              <label for="modalMeaning">中文释义、搭配或记忆线索</label>
              <textarea id="modalMeaning" maxlength="2000" placeholder="例如：学习；研究；仔细观察。搭配：study for an exam">${esc(word.meaning)}</textarea>
            </div>
            <div class="edit-field">
              <label for="modalFormsExtra">补充变形（用逗号分隔）</label>
              <input id="modalFormsExtra" maxlength="500" value="${esc(word.formsExtra)}" placeholder="例如：studies, studying, studied">
            </div>
            <div class="edit-field">
              <label for="modalExamplesExtra">补充例句（每行一条：英文例句 | 中文翻译）</label>
              <textarea id="modalExamplesExtra" maxlength="4000" placeholder="Reading broadens our horizons. | 阅读开阔我们的视野。&#10;Practice makes perfect. | 熟能生巧。">${esc((word.customExamples || []).map((item) => `${item.en} | ${item.zh || ''}`).join('\n'))}</textarea>
            </div>
            <div class="save-row">
              <small>修改会同步保存到数据库</small>
              <button class="btn btn-primary" type="button" data-action="save-word" data-word-id="${word.id}">${icon('check')}保存修改</button>
            </div>
          </div>
          <div class="modal-section">
            <h4>相关变形</h4>
            ${renderFormsDetail(word)}
          </div>
          <div class="modal-section">
            <h4>联网搜索释义与例句</h4>
            <p class="source-note">可打开牛津、朗文、柯林斯、韦氏、剑桥等词典，以及 Tatoeba 和 Bing 作为对照参考。</p>
            ${renderSearchLinks(word)}
          </div>
          <div class="modal-actions">
            <button class="btn btn-secondary" type="button" data-action="refresh-word" data-word-id="${word.id}" ${pending ? 'disabled' : ''}>${icon('refresh')}刷新在线信息</button>
            ${word.mastery < 3 ? `<button class="btn btn-soft" type="button" data-action="mark-mastered" data-word-id="${word.id}">${icon('check-circle')}标记为已掌握</button>` : ''}
            <span class="spacer"></span>
            <button class="btn btn-ghost" type="button" data-action="delete-word" data-word-id="${word.id}">${icon('trash')}删除</button>
          </div>
        </div>
        <div class="modal-column">
          <div class="modal-section">
            <h4>中英释义</h4>
            ${renderModalMeanings(word)}
          </div>
          <div class="modal-section">
            <h4>双语例句</h4>
            ${renderModalExamples(word)}
          </div>
          ${synonymHtml}
          ${sources}
        </div>
      </div>`;
  }

  async function saveModalWord(button) {
    const id = state.modalWordId;
    if (!id) return;
    const meaning = $('#modalMeaning')?.value ?? '';
    const formsExtra = $('#modalFormsExtra')?.value ?? '';
    const customExamples = ($('#modalExamplesExtra')?.value ?? '').split(/\r?\n/).map((line) => {
      const [en, ...rest] = line.split(/\s*[|｜]\s*/);
      return { en: String(en || '').trim(), zh: rest.join(' | ').trim() };
    }).filter((item) => item.en);
    button.disabled = true;
    try {
      const updated = await api(`/api/words/${id}?today=${encodeURIComponent(todayString())}`, {
        method: 'PATCH',
        body: { meaning, forms_extra: formsExtra, custom_examples: customExamples },
      });
      upsertWord(updated);
      state.modalWord = updated;
      renderLookupDependentViews();
      toast('释义与笔记已保存', 'success');
    } catch (error) {
      button.disabled = false;
      if (!(error instanceof AuthError)) toast(error.message || '保存失败，请重试', 'error');
    }
  }

  async function markWordMastered(button) {
    const id = Number(button.dataset.wordId || state.modalWordId);
    if (!id) return;
    button.disabled = true;
    try {
      const updated = await api(`/api/words/${id}?today=${encodeURIComponent(todayString())}`, { method: 'PATCH', body: { mastery: 3 } });
      upsertWord(updated);
      state.modalWord = updated;
      renderLookupDependentViews();
      toast(`「${updated.word}」已标记为已掌握`, 'success');
      loadStats();
    } catch (error) {
      button.disabled = false;
      if (!(error instanceof AuthError)) toast(error.message || '操作失败，请重试', 'error');
    }
  }

  function openConfirm({ title, message, confirmLabel = '确认', action }) {
    $('#confirmTitle').textContent = title;
    $('#confirmMessage').textContent = message;
    $('#confirmOkBtn').textContent = confirmLabel;
    state.confirmAction = action;
    $('#confirmModal').classList.remove('hidden');
  }

  function closeConfirm() {
    $('#confirmModal').classList.add('hidden');
    state.confirmAction = null;
    if (!state.modalWordId) document.body.style.overflow = '';
    $('#confirmOkBtn').disabled = false;
  }

  function requestDeleteWord(wordId) {
    const id = Number(wordId);
    const word = findWord(id);
    if (!word) return;
    openConfirm({
      title: `确认删除「${word.word}」？`,
      message: '删除后无法恢复，这个词的复习记录也会一并清除。',
      confirmLabel: '确认删除',
      action: async () => {
        await api(`/api/words/${id}`, { method: 'DELETE' });
        removeWordFromCache(id);
        closeWordModal();
        toast(`已删除「${word.word}」`, 'success');
        await loadStats();
        if (state.currentView === 'today') await loadTodayWords({ silent: true });
        if (state.libraryLoaded) await loadLibrary({ silent: true });
      },
    });
  }

  async function confirmCurrentAction() {
    const action = state.confirmAction;
    if (!action) return;
    const button = $('#confirmOkBtn');
    button.disabled = true;
    try {
      await action();
      closeConfirm();
    } catch (error) {
      button.disabled = false;
      if (!(error instanceof AuthError)) toast(error.message || '操作失败，请稍后重试', 'error');
    }
  }

  function setReviewModeButtons() {
    $('#reviewDueBtn')?.classList.toggle('active', state.reviewMode === 'due');
    $('#reviewAllBtn')?.classList.toggle('active', state.reviewMode === 'all');
    $('#reviewSpellBtn')?.classList.toggle('active', state.reviewMode === 'spelling');
  }

  function resetSpellingState() {
    state.spellingChecked = false;
    state.spellingCorrect = null;
    state.spellingAnswer = '';
    state.spellingHint = false;
  }

  async function loadReviewQueue(mode = 'due') {
    if (!['due', 'all', 'spelling'].includes(mode)) return;
    const sequence = ++state.reviewRequestSeq;
    state.reviewMode = mode;
    state.reviewLoading = true;
    state.reviewLoaded = true;
    state.reviewQueue = [];
    state.reviewIndex = 0;
    state.reviewRevealed = false;
    state.reviewBusy = false;
    state.reviewSession = { answered: 0, again: 0, uniqueIds: new Set() };
    state.lastReviewAutoplayKey = '';
    state.reviewAutoplayHintShown = false;
    resetSpellingState();
    setReviewModeButtons();
    renderReview();
    try {
      const apiMode = mode === 'spelling' ? 'all' : mode;
      const params = new URLSearchParams({
        today: todayString(),
        mode: apiMode,
        limit: mode === 'due' ? '40' : '30',
      });
      const data = await api(`/api/review/queue?${params.toString()}`);
      if (sequence !== state.reviewRequestSeq) return;
      state.reviewQueue = data.words || [];
      state.reviewQueue.forEach((word) => state.wordCache.set(word.id, word));
      state.reviewLoading = false;
      const count = state.reviewQueue.length;
      if (mode === 'spelling') {
        $('#reviewSubtitle').textContent = count
          ? `已随机抽取 ${count} 个词；看中文释义，输入对应的英文单词或短语。`
          : '词库暂时为空，先录入一些单词再来练习拼写。';
      } else if (mode === 'due') {
        $('#reviewSubtitle').textContent = count
          ? `今天有 ${count} 个词到复习时间；先回忆，再翻面核对。`
          : '今天没有到期词，可以随机复习巩固，或明天再来。';
      } else {
        $('#reviewSubtitle').textContent = `已随机抽取 ${count} 个词，适合考前快速过一遍。`;
      }
      renderReview();
    } catch (error) {
      if (sequence !== state.reviewRequestSeq) return;
      state.reviewLoading = false;
      if (error instanceof AuthError) return;
      state.reviewLoaded = false;
      $('#reviewStage').innerHTML = renderEmptyState({
        iconName: 'info', title: '暂时没能开始复习', text: error.message || '请稍后重试。', buttonText: '重新加载', action: 'review-retry',
      });
    }
  }

  function renderReview() {
    const stage = $('#reviewStage');
    if (state.reviewLoading) {
      stage.innerHTML = `<div class="review-shell">
        <div class="skeleton" style="height:18px;width:180px;margin-bottom:16px"></div>
        <div class="skeleton" style="height:550px;border-radius:28px"></div>
      </div>`;
      return;
    }
    if (!state.reviewQueue.length) {
      if (state.reviewMode === 'due') {
        stage.innerHTML = `<div class="review-empty">
          <div class="done-ring">${icon('check-circle')}</div>
          <h3>今天没有到期词</h3>
          <p>计划内的复习已经清空。想多巩固一下，可以随机抽取词库里的单词来复习。</p>
          <div class="heading-actions">
            <button class="btn btn-primary" type="button" data-action="review-mode" data-mode="all">${icon('shuffle')}随机复习全部</button>
            <button class="btn btn-secondary" type="button" data-view="today">${icon('arrow-left')}返回今日录入</button>
          </div>
        </div>`;
      } else {
        stage.innerHTML = renderEmptyState({
          iconName: 'book', title: '词库还是空的', text: state.reviewMode === 'spelling' ? '先录入一些单词，就可以开始看中文拼英文了。' : '先录入一些单词，期末冲刺时就可以随机抽词复习了。', buttonText: '去录入单词', view: 'today',
        });
      }
      return;
    }
    if (state.reviewIndex >= state.reviewQueue.length) {
      renderReviewDone();
      return;
    }
    const word = state.reviewQueue[state.reviewIndex];
    const total = state.reviewQueue.length;
    const percent = Math.min(100, Math.round((state.reviewIndex / total) * 100));
    const modeName = state.reviewMode === 'due' ? '今日计划' : state.reviewMode === 'spelling' ? '拼写练习' : '随机复习';
    const cardHtml = state.reviewMode === 'spelling'
      ? renderSpellingCard(word)
      : (state.reviewRevealed ? renderReviewBack(word) : renderReviewFront(word));
    stage.innerHTML = `<div class="review-shell">
      <div class="review-progress-row">
        <span>${modeName} · 第 <strong>${state.reviewIndex + 1}</strong> / ${total} 张</span>
        <span>${state.reviewMode === 'spelling' ? `已拼写 ${state.reviewSession.answered} 次 · 错误 ${state.reviewSession.again} 次` : `本轮已回忆 ${state.reviewSession.answered} 次`}</span>
      </div>
      <div class="progress-track"><div class="progress-fill" style="width:${percent}%"></div></div>
      ${cardHtml}
    </div>`;
    if (state.reviewMode !== 'spelling' && !state.reviewRevealed) {
      const autoplayKey = `${word.id}:${state.reviewIndex}:${state.reviewSession.answered}`;
      if (state.lastReviewAutoplayKey !== autoplayKey) {
        state.lastReviewAutoplayKey = autoplayKey;
        window.setTimeout(() => autoPlayReviewWord(word), 80);
      }
    }
    if (state.reviewMode === 'spelling' && !state.spellingChecked) {
      window.setTimeout(() => $('#spellingInput')?.focus(), 40);
    }
  }

  function renderReviewFront(word) {
    return `<div class="flashcard">
      <div class="flashcard-front">
        <div class="flashcard-topline">
          ${statusBadge(word)}
          ${word.isDue ? '<span class="badge badge-due">今日待复习</span>' : ''}
          ${lookupBadge(word)}
        </div>
        <h2 class="flashcard-word">${esc(word.word)}</h2>
        <p class="flashcard-phonetic">${esc(word.phonetic || '音标待补全')}</p>
        <div class="flashcard-audios">${renderAudioButtons(word)}</div>
        <p class="flashcard-hint">卡片出现时会自动播放一遍标准读音；先回忆中文释义、词形和例句，再翻面核对</p>
      </div>
    </div>
    <div class="reveal-row">
      <button class="btn btn-primary btn-large" type="button" data-action="review-reveal">${icon('eye')}查看答案 <kbd>Space</kbd></button>
    </div>`;
  }

  function spellingPosLabel(word) {
    const labels = [];
    for (const meaning of (word.dictionary?.meanings || [])) {
      const label = meaning.partOfSpeechZh || meaning.partOfSpeech || '';
      if (label && !labels.includes(label)) labels.push(label);
    }
    return labels.slice(0, 2).join(' · ');
  }

  function normalizeSpelling(value) {
    return String(value || '').normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9]/g, '');
  }

  function renderSpellingCard(word) {
    const meanings = getChineseMeanings(word).slice(0, 3);
    const meaning = meanings.join('；') || displayMeaning(word) || '暂无中文释义，可以先到词库详情里补全。';
    const pos = spellingPosLabel(word);
    if (state.spellingChecked) {
      const correct = Boolean(state.spellingCorrect);
      const answer = state.spellingAnswer ? `<p class="spelling-wrong-answer">你的输入：${esc(state.spellingAnswer)}</p>` : '';
      return `<div class="flashcard spelling-card">
        <div class="spelling-inner">
          <div class="spelling-result-icon ${correct ? '' : 'wrong'}">${icon(correct ? 'check' : 'info')}</div>
          <h3 class="spelling-result-title">${correct ? '拼写正确' : '拼写有误'}</h3>
          <p class="spelling-result-meaning">中文释义：${esc(meaning)}</p>
          <div class="spelling-answer-line">正确答案：<strong>${esc(word.word)}</strong></div>
          ${answer}
          <div class="spelling-actions">
            ${!correct ? `<button class="btn btn-secondary" type="button" data-action="spelling-retry">${icon('refresh')}再试一次</button>` : ''}
            <button class="btn btn-primary" type="button" data-action="spelling-next">${icon('arrow')}下一题 <kbd>Enter</kbd></button>
          </div>
        </div>
      </div>`;
    }
    const rawWord = String(word.word || '');
    const letters = rawWord.replace(/[^A-Za-z]/g, '');
    const hintHtml = state.spellingHint
      ? `<p class="spelling-hint">提示：首字母 ${esc((letters[0] || '').toUpperCase())} · 共 ${letters.length} 个字母</p>`
      : '';
    return `<div class="flashcard spelling-card">
      <div class="spelling-inner">
        <div class="spelling-kicker">看中文 · 拼英文</div>
        <div class="flashcard-topline">${statusBadge(word)}${word.isDue ? '<span class="badge badge-due">今日待复习</span>' : ''}</div>
        <div class="spelling-meaning">${esc(meaning)}</div>
        ${pos ? `<p class="spelling-pos">${esc(pos)}</p>` : ''}
        ${hintHtml}
        <form id="spellingForm" class="spelling-form" autocomplete="off">
          <label class="sr-only" for="spellingInput">输入对应的英文单词或短语</label>
          <input id="spellingInput" class="spelling-input" type="text" maxlength="80" value="${esc(state.spellingAnswer)}" placeholder="输入英文单词或短语" autocomplete="off" autocapitalize="off" spellcheck="false">
          <button class="btn btn-primary btn-large" type="submit">${icon('check-circle')}检查拼写</button>
        </form>
        <div class="spelling-actions">
          <button class="text-button" type="button" data-action="spelling-hint">${icon('info')}提示首字母和字母数</button>
          <button class="text-button" type="button" data-action="spelling-skip">不会，直接看答案</button>
        </div>
        <p class="flashcard-hint">忽略大小写、空格和标点；短语请按顺序输入英文。</p>
      </div>
    </div>`;
  }

  function handleSpellingSubmit(event) {
    event.preventDefault();
    if (state.reviewBusy || state.spellingChecked) return;
    const word = state.reviewQueue[state.reviewIndex];
    if (!word) return;
    const input = $('#spellingInput');
    const answer = String(input?.value || '').trim();
    if (!answer) {
      toast('请先输入英文拼写', 'info');
      input?.focus();
      return;
    }
    const correct = normalizeSpelling(answer) === normalizeSpelling(word.word);
    state.spellingChecked = true;
    state.spellingCorrect = correct;
    state.spellingAnswer = answer;
    state.reviewSession.answered += 1;
    state.reviewSession.uniqueIds.add(word.id);
    if (!correct) {
      state.reviewSession.again += 1;
      state.reviewQueue.push({ ...word });
    }
    renderReview();
    if (correct) toast('拼写正确', 'success', 1800);
  }

  function showSpellingHint() {
    if (state.spellingChecked) return;
    state.spellingHint = true;
    state.spellingAnswer = $('#spellingInput')?.value || '';
    renderReview();
  }

  function skipSpellingAnswer() {
    if (state.spellingChecked) return;
    const word = state.reviewQueue[state.reviewIndex];
    if (!word) return;
    state.spellingChecked = true;
    state.spellingCorrect = false;
    state.spellingAnswer = String($('#spellingInput')?.value || '').trim();
    state.reviewSession.answered += 1;
    state.reviewSession.uniqueIds.add(word.id);
    state.reviewSession.again += 1;
    state.reviewQueue.push({ ...word });
    renderReview();
  }

  function retrySpelling() {
    const word = state.reviewQueue[state.reviewIndex];
    if (word && state.reviewQueue.length > state.reviewIndex + 1) {
      const last = state.reviewQueue[state.reviewQueue.length - 1];
      if (last && last.id === word.id) state.reviewQueue.pop();
    }
    resetSpellingState();
    renderReview();
  }

  function nextSpelling() {
    if (!state.spellingChecked) return;
    state.reviewIndex += 1;
    resetSpellingState();
    renderReview();
  }

  function renderMiniDefinitions(word) {
    const items = [];
    for (const meaning of (word.dictionary?.meanings || []).slice(0, 2)) {
      for (const definition of (meaning.definitions || []).slice(0, 1)) {
        items.push(`<li><span class="pos-label">${esc(meaning.partOfSpeechZh || meaning.partOfSpeech || '释义')}</span>${definition.definitionZh ? `<strong class="mini-zh">${esc(definition.definitionZh)}</strong>${definition.definition ? `<span class="mini-en">${esc(definition.definition)}</span>` : ''}` : esc(definition.definition)}</li>`);
      }
    }
    if (!items.length) {
      return '<p class="source-note">暂未获取英文释义，可以在词库详情里刷新在线信息。</p>';
    }
    return `<ul class="back-definition-list">${items.join('')}</ul>`;
  }

  function renderReviewExamples(word) {
    const customExamples = (Array.isArray(word.customExamples) ? word.customExamples : []).map((item) => ({ ...item, source: '我的补充例句' }));
    const examples = [...customExamples, ...(word.dictionary?.examples || [])].slice(0, 2);
    if (!examples.length) {
      const url = `https://www.bing.com/search?q=${encodeURIComponent(`${word.word} example sentences`)}`;
      return `<p class="source-note">暂无缓存例句。<a class="search-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon('link')}去 Bing 搜索例句</a></p>`;
    }
    return examples.map((example) => `<div class="back-example">
      <p>${highlightSentence(example.en, word)}</p>
      ${example.zh ? `<p class="example-zh">${esc(example.zh)}</p>` : ''}
    </div>`).join('');
  }

  function renderReviewBack(word) {
    const meaning = displayMeaning(word);
    return `<div class="flashcard">
      <div class="flashcard-back">
        <div class="back-word-row">
          <div>
            <h3>${esc(word.word)}</h3>
            ${word.phonetic ? `<span class="word-phonetic">${esc(word.phonetic)}</span>` : ''}
          </div>
          <div class="flashcard-audios">${renderAudioButtons(word)}</div>
        </div>
        <div class="back-meaning">${esc(meaning || '还没有中文释义；可以在词库详情中补充自己的记忆线索。')}</div>
        <div class="back-grid">
          <div class="back-block">
            <h4>简明释义</h4>
            ${renderMiniDefinitions(word)}
          </div>
          <div>
            <div class="back-block">
              <h4>相关变形</h4>
              ${renderFormsDetail(word)}
            </div>
            <div class="back-block">
              <h4>例句</h4>
              ${renderReviewExamples(word)}
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="rating-panel">
      <p class="rating-title">这次回忆得怎么样？你的选择会决定下次复习时间</p>
      <div class="rating-grid">
        <button class="rating-btn rating-again" type="button" data-action="review-rate" data-rating="again"><strong>忘记了</strong><small>今天稍后再见 · 1</small></button>
        <button class="rating-btn rating-hard" type="button" data-action="review-rate" data-rating="hard"><strong>有点模糊</strong><small>尽快巩固 · 2</small></button>
        <button class="rating-btn rating-good" type="button" data-action="review-rate" data-rating="good"><strong>记得清楚</strong><small>按计划拉长间隔 · 3</small></button>
        <button class="rating-btn rating-easy" type="button" data-action="review-rate" data-rating="easy"><strong>脱口而出</strong><small>拉长间隔 · 4</small></button>
      </div>
    </div>`;
  }

  function renderReviewDone() {
    const session = state.reviewSession;
    const uniqueCount = session.uniqueIds.size;
    const isSpelling = state.reviewMode === 'spelling';
    $('#reviewStage').innerHTML = `<div class="review-done">
      <div class="done-ring">${icon('check')}</div>
      <h3>${isSpelling ? '这一轮拼写练习完成！' : '这一轮复习完成！'}</h3>
      <p>${isSpelling
        ? (session.again ? '写错或跳过拼写的词已经重新排进这一轮，再拼一次就会更牢。' : '每个词都成功拼出来了，继续保持这种主动回忆的节奏。')
        : (session.again ? '刚才按过「忘记了」的词已重新排进这一轮，多见面几次就会慢慢变熟。' : '每一张卡片都认真回忆过，保持这个节奏，期末会更从容。')}</p>
      <div class="done-stats">
        <div class="done-stat"><strong>${uniqueCount}</strong><span>${isSpelling ? '练习词数' : '复习卡片'}</span></div>
        <div class="done-stat"><strong>${session.answered}</strong><span>${isSpelling ? '拼写次数' : '回忆次数'}</span></div>
        <div class="done-stat"><strong>${session.again}</strong><span>${isSpelling ? '写错次数' : '需要巩固'}</span></div>
      </div>
      <div class="heading-actions">
        <button class="btn btn-primary" type="button" data-action="review-mode" data-mode="${state.reviewMode}">${icon('refresh')}再来一轮</button>
        <button class="btn btn-secondary" type="button" data-view="today">${icon('arrow-left')}返回今日录入</button>
      </div>
    </div>`;
  }

  function revealReview() {
    if (state.reviewBusy || state.reviewRevealed || state.reviewIndex >= state.reviewQueue.length) return;
    state.reviewRevealed = true;
    renderReview();
  }

  async function rateReview(rating) {
    if (state.reviewBusy || !state.reviewRevealed) return;
    const word = state.reviewQueue[state.reviewIndex];
    if (!word) return;
    const allowed = ['again', 'hard', 'good', 'easy'];
    if (!allowed.includes(rating)) return;
    state.reviewBusy = true;
    $$('.rating-btn').forEach((button) => { button.disabled = true; });
    try {
      const updated = await api(`/api/words/${word.id}/review`, {
        method: 'POST',
        body: { rating, today: todayString() },
      });
      upsertWord(updated);
      state.reviewSession.answered += 1;
      state.reviewSession.uniqueIds.add(word.id);
      if (rating === 'again') {
        state.reviewSession.again += 1;
        state.reviewQueue.push({ ...updated });
      }
      state.reviewIndex += 1;
      state.reviewRevealed = false;
      state.reviewBusy = false;
      renderReview();
      loadStats();
    } catch (error) {
      state.reviewBusy = false;
      renderReview();
      if (!(error instanceof AuthError)) toast(error.message || '复习记录保存失败，请重试', 'error');
    }
  }

  async function handleReviewMode(mode) {
    if (!['due', 'all', 'spelling'].includes(mode)) return;
    await loadReviewQueue(mode);
  }

  function stopCurrentAudio() {
    if (state.currentAudio) {
      try { state.currentAudio.pause(); } catch { /* ignore */ }
      state.currentAudio = null;
    }
    $$('.playing').forEach((node) => node.classList.remove('playing'));
  }

  function speakWithTTS(word, button) {
    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      toast('当前浏览器不支持语音朗读，可以试试词条里的英音/美音按钮', 'warning');
      return;
    }
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(word);
      utterance.lang = 'en-US';
      utterance.rate = 0.86;
      if (button) button.classList.add('playing');
      const clear = () => button?.classList.remove('playing');
      utterance.onend = clear;
      utterance.onerror = clear;
      window.speechSynthesis.speak(utterance);
    } catch {
      if (button) button.classList.remove('playing');
      toast('语音朗读暂时不可用，请稍后再试', 'warning');
    }
  }

  async function playWordAudio(wordId, audioUrl, button, options = {}) {
    const word = findWord(wordId)?.word || '';
    let candidates = [];
    if (audioUrl) candidates.push(audioUrl);
    const found = findWord(wordId);
    if (found) {
      candidates.push(youdaoAudioUrl(found.word, 2), youdaoAudioUrl(found.word, 1));
      for (const item of found.dictionary?.audios || []) {
        const url = safeUrl(item.url);
        if (url) candidates.push(url);
      }
      const primary = safeUrl(found.audioUrl);
      if (primary) candidates.push(primary);
    }
    const url = Array.from(new Set(candidates)).map(safeUrl).find(Boolean);
    if (!url) {
      stopCurrentAudio();
      speakWithTTS(word, button);
      return true;
    }
    stopCurrentAudio();
    const audio = new Audio(url);
    audio.preload = 'auto';
    state.currentAudio = audio;
    button?.classList.add('playing');
    let fellBack = false;
    const clear = () => {
      button?.classList.remove('playing');
      if (state.currentAudio === audio) state.currentAudio = null;
    };
    audio.addEventListener('ended', clear, { once: true });
    audio.addEventListener('error', () => {
      clear();
      if (!fellBack) {
        fellBack = true;
        speakWithTTS(word, button);
      }
    }, { once: true });
    try {
      await audio.play();
      return true;
    } catch (error) {
      clear();
      if (options.autoPlay && error && error.name === 'NotAllowedError') return false;
      if (!fellBack) {
        fellBack = true;
        speakWithTTS(word, button);
      }
      return true;
    }
  }

  async function autoPlayReviewWord(word) {
    if (!word || state.currentView !== 'review' || state.reviewRevealed) return;
    const button = $('.flashcard-audios .audio-pill');
    const started = await playWordAudio(word.id, youdaoAudioUrl(word.word, 2), button, { autoPlay: true });
    if (started === false && !state.reviewAutoplayHintShown) {
      state.reviewAutoplayHintShown = true;
      const hint = $('.flashcard-hint');
      if (hint) hint.textContent = '浏览器拦截了自动播放，请点击上方喇叭听一遍标准读音，再继续回忆';
    }
  }


  // -----------------------------------------------------------------------
  // Daily CET-4 argumentative essay notebook
  // -----------------------------------------------------------------------

  function countEnglishWords(text) {
    const matches = String(text || '').match(/[A-Za-z]+(?:['’\-][A-Za-z]+)*/g);
    return matches ? matches.length : 0;
  }

  function formatEssayUpdatedAt(value) {
    if (!value) return '';
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return '';
    const now = new Date();
    const time = `${String(parsed.getHours()).padStart(2, '0')}:${String(parsed.getMinutes()).padStart(2, '0')}`;
    if (parsed.toDateString() === now.toDateString()) return `今天 ${time}`;
    return `${parsed.getMonth() + 1}月${parsed.getDate()}日 ${time}`;
  }

  function setEssaySaveState(mode, text) {
    const element = $('#essaySaveState');
    if (!element) return;
    element.className = `essay-save-state ${mode || ''}`.trim();
    element.textContent = text;
  }

  function renderEssayMiniStats() {
    const stats = state.stats;
    const list = state.essays.list || [];
    const total = stats?.essayTotal ?? list.length;
    const average = stats?.essayAverageScore ?? (list.length ? list.reduce((sum, item) => sum + Number(item.score || 0), 0) / list.length : 0);
    const todayCount = stats?.essayTodayCount ?? (list.some((item) => item.entryDate === todayString()) ? 1 : 0);
    if ($('#essayStatTotal')) $('#essayStatTotal').textContent = String(total);
    if ($('#essayStatAverage')) $('#essayStatAverage').textContent = Number(average || 0).toFixed(1);
    if ($('#essayStatToday')) $('#essayStatToday').textContent = String(todayCount);
  }

  async function initializeEssays() {
    state.essays.initialized = true;
    const day = todayString();
    state.essays.editorDate = day;
    $('#essayDate').value = day;
    await Promise.allSettled([loadEssayList(), loadStats()]);
    await loadEssayForDate(day);
    renderEssayMiniStats();
  }

  function updateEssayWordCount() {
    const count = countEnglishWords($('#essayContent')?.value || '');
    const target = $('#essayWordCount');
    if (target) target.textContent = `${count} 词 · 建议 120–180`;
  }

  const ESSAY_THEME_MODELS = {
    technology: {
      label: '科技与网络',
      keywords: ['technology', 'internet', 'online', 'smartphone', 'mobile phone', 'cell phone', 'social media', 'artificial intelligence', 'ai', 'computer', 'digital', 'short video', 'game', 'algorithm', '人工智能', '网络', '手机', '短视频', '科技'],
      angleZh: '科技与网络：技术工具、媒介使用和数字生活',
      intro: 'It reflects the growing role of technology in study, work, and daily communication.',
      point1: 'technology can improve efficiency by providing quick access to information and new ways of learning.',
      example: 'For instance, students can use online courses and digital tools to review difficult points or finish group tasks more effectively.',
      point2: 'at the same time, clear rules and self-discipline are essential for preventing distraction and over-dependence.',
      counter: 'some people argue that technology brings addiction, shallow thinking, or privacy risks.',
      rebuttal: 'these dangers are real, but they call for better guidance rather than a complete refusal to use technology.',
      conclusion: 'technology should serve people rather than control them, and responsible use is the key to real benefit.',
      vocab: [{ en: 'double-edged sword', zh: '双刃剑' }, { en: 'self-discipline', zh: '自律' }, { en: 'digital literacy', zh: '数字素养' }, { en: 'information overload', zh: '信息过载' }, { en: 'make full use of', zh: '充分利用' }],
    },
    education: {
      label: '教育成长',
      keywords: ['college', 'student', 'school', 'education', 'study', 'learn', 'course', 'exam', 'homework', 'teacher', 'university', 'reading', 'library', 'part-time', 'campus', 'major', 'skill', '兼职', '大学', '学生', '教育', '学习', '校园', '考试'],
      angleZh: '教育成长：学习方式、能力培养与校园生活',
      intro: 'It involves how students balance knowledge, practical skills, and personal growth.',
      point1: 'taking part in practical activities helps students turn book knowledge into real ability and learn responsibility.',
      example: 'For example, a student who takes a part-time job, joins a volunteer project, or works in a team must learn to plan time and communicate effectively.',
      point2: 'a supportive learning environment also encourages students to think independently and make sensible choices.',
      counter: 'some people worry that such experiences may take time away from study.',
      rebuttal: 'however, this risk can be controlled when students set clear priorities and schools provide proper guidance.',
      conclusion: 'education should prepare students for real life as well as for examinations.',
      vocab: [{ en: 'take a balanced approach', zh: '采取平衡的方法' }, { en: 'time management', zh: '时间管理' }, { en: 'practical ability', zh: '实践能力' }, { en: 'independent thinking', zh: '独立思考' }, { en: 'academic performance', zh: '学业表现' }],
    },
    environment: {
      label: '环境与可持续',
      keywords: ['environment', 'environmental protection', 'protect the environment', 'pollution', 'climate', 'energy', 'plastic', 'waste', 'green', 'carbon', 'recycle', 'sustainable', 'nature', 'water', '环境', '环境保护', '污染', '能源', '塑料', '垃圾', '低碳', '环保'],
      angleZh: '环境与可持续：个人习惯、公共政策与绿色发展',
      intro: 'It concerns how individual habits and public policies can protect the natural environment.',
      point1: 'small everyday actions can reduce waste and save energy when they are turned into lasting habits.',
      example: 'For example, using reusable bags, sorting rubbish, and taking public transport can cut pollution and raise public awareness.',
      point2: 'meanwhile, clear policies and technological innovation can make green choices easier for everyone.',
      counter: 'some people think that individual actions are too small to make a real difference.',
      rebuttal: 'however, social change begins with millions of small choices, and public policies become effective only when citizens support them.',
      conclusion: 'environmental protection requires both personal responsibility and collective action.',
      vocab: [{ en: 'raise awareness', zh: '提高意识' }, { en: 'sustainable development', zh: '可持续发展' }, { en: 'take action', zh: '采取行动' }, { en: 'renewable energy', zh: '可再生能源' }, { en: 'strike a balance', zh: '取得平衡' }],
    },
    health: {
      label: '健康与生活',
      keywords: ['health', 'mental health', 'physical health', 'exercise', 'sport', 'sleep', 'diet', 'food', 'stress', 'mental', 'smoking', 'obesity', 'medical', 'hospital', '健康', '心理健康', '运动', '睡眠', '饮食', '压力', '心理', '吸烟', '肥胖'],
      angleZh: '健康与生活：身体状态、心理压力和生活方式',
      intro: 'It is closely related to physical well-being, mental health, and the quality of college life.',
      point1: 'healthy habits can improve energy, concentration, and resistance to stress.',
      example: 'For example, regular exercise, enough sleep, and a balanced diet can help students stay focused in class and reduce anxiety.',
      point2: 'schools and families also have a duty to provide a healthy environment and reliable information.',
      counter: 'some people regard health as a purely personal issue and believe that outside intervention is unnecessary.',
      rebuttal: 'nevertheless, personal choices are strongly influenced by the environment, so reasonable support and rules are necessary.',
      conclusion: 'good health is not only an individual goal but also the foundation of a productive and happy life.',
      vocab: [{ en: 'physical and mental health', zh: '身心健康' }, { en: 'develop a healthy lifestyle', zh: '养成健康生活方式' }, { en: 'relieve stress', zh: '缓解压力' }, { en: 'balanced diet', zh: '均衡饮食' }, { en: 'be beneficial to', zh: '对……有益' }],
    },
    society: {
      label: '社会与文化',
      keywords: ['culture', 'tradition', 'festival', 'history', 'museum', 'travel', 'tourism', 'volunteer', 'charity', 'community', 'friendship', 'family', 'communication', 'cooperation', 'competition', 'society', '文化', '传统', '节日', '历史', '旅游', '志愿者', '社区', '友谊', '家庭', '沟通', '合作', '竞争'],
      angleZh: '社会与文化：文化传承、人际交往和社会责任',
      intro: 'It reflects the values, traditions, and relationships that shape modern society.',
      point1: 'protecting cultural traditions helps people understand their identity and build a sense of belonging.',
      example: 'For example, museums, festivals, and community activities can bring different generations together and make history alive.',
      point2: 'open communication and respect for differences are equally important in a diverse society.',
      counter: 'some people worry that traditional practices may conflict with modern life or individual freedom.',
      rebuttal: 'however, tradition does not mean blind imitation; it can be kept alive through creative adaptation and mutual respect.',
      conclusion: 'a healthy society needs both cultural confidence and an open, tolerant attitude.',
      vocab: [{ en: 'cultural confidence', zh: '文化自信' }, { en: 'sense of belonging', zh: '归属感' }, { en: 'mutual respect', zh: '相互尊重' }, { en: 'preserve traditions', zh: '保护传统' }, { en: 'bring people together', zh: '把人凝聚起来' }],
    },
    career: {
      label: '就业与经济',
      keywords: ['job', 'career', 'work', 'money', 'economy', 'consumption', 'shopping', 'employment', 'salary', 'business', 'innovation', 'startup', '就业', '工作', '金钱', '消费', '经济', '创业', '职业'],
      angleZh: '就业与经济：个人选择、职业发展和社会责任',
      intro: 'It concerns personal choices, career development, and the healthy growth of society.',
      point1: 'making sensible economic choices helps individuals use limited resources efficiently and prepare for future responsibilities.',
      example: 'For example, students who learn to budget and evaluate job opportunities are better prepared for independent life after graduation.',
      point2: 'fair rules and long-term thinking are also necessary for sustainable development.',
      counter: 'some people focus only on short-term gains and ignore possible costs.',
      rebuttal: 'however, true success depends on a balance between immediate benefits and long-term stability.',
      conclusion: 'both individuals and society should make responsible choices that create lasting value.',
      vocab: [{ en: 'long-term benefit', zh: '长期收益' }, { en: 'financial awareness', zh: '理财意识' }, { en: 'make a sensible choice', zh: '作出明智选择' }, { en: 'sustainable growth', zh: '可持续增长' }, { en: "broaden one's horizons", zh: '开阔眼界' }],
    },
    generic: {
      label: '综合议论',
      keywords: [],
      angleZh: '综合议论：围绕现象、观点或选择展开有层次的论证',
      intro: 'It raises a practical question about how people should make balanced decisions in a changing world.',
      point1: 'clear reasoning and a sense of responsibility are essential when we deal with this issue.',
      example: 'For example, instead of following a trend blindly, we should consider both immediate effects and long-term consequences.',
      point2: 'cooperation between individuals and institutions can also create a more supportive environment.',
      counter: 'some people may prefer a simple and extreme answer because it seems easier to follow.',
      rebuttal: 'nevertheless, real life is complex, and a balanced approach usually produces more reliable results.',
      conclusion: 'a thoughtful choice, supported by reasonable rules and consistent action, is the best way to answer this question.',
      vocab: [{ en: 'from a long-term perspective', zh: '从长远角度看' }, { en: 'strike a balance', zh: '取得平衡' }, { en: 'take responsibility', zh: '承担责任' }, { en: 'make a difference', zh: '产生积极影响' }, { en: 'contribute to', zh: '有助于' }],
    },
  };


  const ESSAY_THEME_ZH = {
    technology: {
      intro: '这体现了科技在学习、工作和日常交流中日益重要的作用。',
      point1: '科技能够通过快速获取信息和提供新的学习方式提高效率。',
      example: '例如，学生可以利用网课和数字工具有效复习难点或完成小组任务。',
      point2: '与此同时，明确的规则和自律对于防止分心和过度依赖至关重要。',
      counter: '有人认为科技会带来成瘾、浅层思考或隐私风险。',
      rebuttal: '这些风险确实存在，但它们需要更好的引导，而不是完全拒绝使用科技。',
      conclusion: '科技应当服务而不是控制人，负责任地使用科技才是真正受益的关键。',
    },
    education: {
      intro: '它涉及学生如何平衡知识学习、实践能力和个人成长。',
      point1: '参加实践活动有助于学生把书本知识转化为真实能力，并学会承担责任。',
      example: '例如，做兼职、参加志愿项目或在团队中合作的学生，都必须学会规划时间并有效沟通。',
      point2: '支持性的学习环境也能鼓励学生独立思考并作出明智选择。',
      counter: '有些人担心这些经历会占用学习时间。',
      rebuttal: '然而，只要学生明确优先级、学校提供适当指导，这种风险是可以控制的。',
      conclusion: '教育既要为考试做准备，也要为现实生活做准备。',
    },
    environment: {
      intro: '它关系到个人习惯和公共政策如何保护自然环境。',
      point1: '当日常的小行动变成长期习惯时，就能减少浪费并节约能源。',
      example: '例如，使用环保袋、垃圾分类和乘坐公共交通都能减少污染并提高公众意识。',
      point2: '与此同时，明确的政策和技术创新可以让绿色选择对每个人都更容易。',
      counter: '有人认为个人行动太渺小，难以产生真正影响。',
      rebuttal: '然而，社会变化始于千千万万个小选择，公共政策也只有得到公民支持才会有效。',
      conclusion: '环境保护既需要个人责任，也需要集体行动。',
    },
    health: {
      intro: '它与身体健康、心理健康和大学生的生活质量密切相关。',
      point1: '健康习惯能够提高精力、专注力和抗压能力。',
      example: '例如，规律运动、充足睡眠和均衡饮食可以帮助学生在课堂上保持专注并减轻焦虑。',
      point2: '学校和家庭也有责任提供健康的环境和可靠的信息。',
      counter: '有人认为健康完全是个人问题，不需要外部干预。',
      rebuttal: '然而，个人选择会受到环境的强烈影响，因此合理的支持和规则是必要的。',
      conclusion: '健康不仅是个人的目标，也是高效学习和幸福生活的基础。',
    },
    society: {
      intro: '它反映了塑造现代社会的价值观、传统和人际关系。',
      point1: '保护文化传统有助于人们理解自己的身份并建立归属感。',
      example: '例如，博物馆、节日和社区活动能够把不同代际的人联系在一起，让历史鲜活起来。',
      point2: '开放沟通和尊重差异在多元社会中同样重要。',
      counter: '有些人担心传统做法可能与现代生活或个人自由发生冲突。',
      rebuttal: '然而，传统并不意味着盲目模仿，它可以通过创造性转化和相互尊重保持生命力。',
      conclusion: '一个健康的社会既需要文化自信，也需要开放包容的态度。',
    },
    career: {
      intro: '它关系到个人选择、职业发展以及社会的健康成长。',
      point1: '作出明智的经济选择有助于个人高效利用有限资源，并为未来责任做好准备。',
      example: '例如，学会预算和评估工作机会的学生，毕业后能更好地适应独立生活。',
      point2: '公平规则和长期思维对可持续发展同样必要。',
      counter: '有些人只关注短期收益，而忽视可能的代价。',
      rebuttal: '然而，真正的成功取决于眼前利益与长期稳定之间的平衡。',
      conclusion: '个人和社会都应作出能够创造长期价值、负责任的选择。',
    },
    generic: {
      intro: '它提出了一个现实问题：在不断变化的世界中，人们应如何作出平衡的决定。',
      point1: '处理这一问题时，清晰的推理和责任感至关重要。',
      example: '例如，我们不应盲目追随潮流，而应同时考虑眼前效果和长期后果。',
      point2: '个人与机构之间的合作也能营造更有支持性的环境。',
      counter: '有些人可能更倾向于简单极端的答案，因为那样似乎更容易遵循。',
      rebuttal: '然而，现实生活十分复杂，平衡的方法通常能带来更可靠的结果。',
      conclusion: '经过思考的选择，加上合理的规则和持续行动，才是回答这一问题的最佳方式。',
    },
  };

  const ESSAY_TITLE_STOPWORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'are', 'was', 'were', 'will', 'would', 'should', 'could', 'can', 'may', 'might', 'must', 'about', 'into', 'onto', 'your', 'their', 'our', 'you', 'they', 'them', 'how', 'why', 'what', 'when', 'where', 'which', 'who', 'whom', 'whose', 'more', 'most', 'than', 'not', 'but', 'its', 'his', 'her', 'does', 'did', 'doing', 'being', 'been', 'people', 'person']);

  function detectEssayTheme(title) {
    const lower = String(title || '').toLowerCase();
    let bestKey = 'generic';
    let bestScore = 0;
    for (const key of ['technology', 'education', 'environment', 'health', 'society', 'career']) {
      const theme = ESSAY_THEME_MODELS[key];
      let score = 0;
      for (const keyword of theme.keywords) {
        const k = keyword.toLowerCase();
        const matched = /^[a-z]{1,3}$/.test(k) ? new RegExp(`\\b${k}\\b`).test(lower) : lower.includes(k);
        if (matched) score += k.includes(' ') ? 3 : (k.length <= 3 ? 2 : 1);
      }
      if (score > bestScore) {
        bestScore = score;
        bestKey = key;
      }
    }
    return { key: bestKey, theme: ESSAY_THEME_MODELS[bestKey] };
  }

  function detectEssayTaskType(title) {
    const text = String(title || '').toLowerCase();
    if (/which|more important|rather than|instead of|比较|哪个|还是/.test(text)) return '比较选择';
    if (/should|是否|该不该|应该|要不要/.test(text)) return '观点论证';
    if (/impact|influence|effect|consequence|利弊|影响/.test(text)) return '利弊影响';
    if (/why|cause|reason|原因|为什么/.test(text)) return '原因分析';
    if (/how|ways|measures|如何|怎样|措施|解决/.test(text)) return '问题解决';
    return '综合议论';
  }

  function buildEssayStance(title) {
    const text = String(title || '').toLowerCase();
    const has = (...parts) => parts.some((part) => text.includes(part));
    if (has('part-time', 'part time', '兼职')) {
      return { en: 'In my view, college students should be encouraged to take part-time jobs, provided that study remains their first priority.', zh: '大学生可以适度做兼职，但必须以学业为重。' };
    }
    if (has('artificial intelligence', 'ai ', ' ai', 'ai.', '人工智能')) {
      return { en: 'In my view, students should learn to use AI tools responsibly rather than reject them or depend on them blindly.', zh: '应学会负责任地使用人工智能，而不是盲目排斥或依赖。' };
    }
    if (has('mobile phone', 'smartphone', 'cell phone', '手机')) {
      return { en: 'In my view, mobile phones should be guided by clear rules rather than completely banned in learning environments.', zh: '手机不应一刀切禁止，而应用清晰规则加以引导。' };
    }
    if (has('online learning', 'online course', 'distance learning', '线上学习', '网课')) {
      return { en: 'In my view, online learning is a valuable supplement to classroom teaching when it is carefully organized.', zh: '线上学习组织得当，是课堂教学的有益补充。' };
    }
    if (has('environment', 'pollution', 'climate', 'environmental', '环保', '环境')) {
      return { en: 'In my view, protecting the environment requires both lasting personal habits and effective public policies.', zh: '保护环境需要个人长期行动与有效公共政策相结合。' };
    }
    if (has('mental health', 'physical health', 'health', '健康')) {
      return { en: 'In my view, colleges should promote students\' physical and mental health through education, support services, and a healthier campus culture.', zh: '高校应通过教育、支持和健康校园文化促进学生身心健康。' };
    }
    if (has('ban', 'prohibit', 'forbid', '禁止', '取消')) {
      return { en: 'In my view, strict limits and better guidance are more practical than a total ban.', zh: '严格限制和正确引导比简单全面禁止更可行。' };
    }
    if (has('which', 'more important', 'rather than', 'instead of', '比较', '哪个', '还是')) {
      return { en: 'In my view, a balanced approach that combines the advantages of both sides is more reasonable than an extreme choice.', zh: '兼顾双方优势的平衡方案比极端选择更合理。' };
    }
    if (has('do you agree', 'agree or disagree', 'to what extent', '是否同意', '你是否')) {
      return { en: 'I largely agree with this view, although it should be applied with sound judgment.', zh: '总体上赞同这一观点，但实际应用时需要把握边界。' };
    }
    if (has('should', '是否', '该不该', '应该', '要不要')) {
      return { en: 'In my view, a reasonable balance is more important than an extreme choice.', zh: '关键在于合理平衡，而不是走极端。' };
    }
    return { en: 'From my perspective, this issue should be judged by its long-term effects rather than by short-term convenience.', zh: '应从长期影响和实际效果出发综合判断。' };
  }

  function extractEssayKeywords(title) {
    const raw = String(title || '');
    const words = raw.match(/[A-Za-z][A-Za-z'\-]{2,}/g) || [];
    const result = [];
    for (const word of words) {
      const lower = word.toLowerCase();
      if (ESSAY_TITLE_STOPWORDS.has(lower)) continue;
      if (!result.includes(lower)) result.push(lower);
      if (result.length >= 6) break;
    }
    if (!result.length) {
      const chinese = raw.match(/[\u4e00-\u9fff]{2,}/g) || [];
      chinese.slice(0, 3).forEach((item) => result.push(item));
    }
    return result;
  }

  function generateModelEssay(title, userContent = '') {
    const cleanTitle = String(title || '').replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 180);
    const { key, theme } = detectEssayTheme(cleanTitle);
    const taskType = detectEssayTaskType(cleanTitle);
    const stance = buildEssayStance(cleanTitle);
    const keywords = extractEssayKeywords(cleanTitle);
    const isEnglishTitle = /[A-Za-z]{3,}/.test(cleanTitle);
    const opening = isEnglishTitle
      ? `The question “${cleanTitle}” is widely discussed among college students today. Some people support the idea, while others express doubts.`
      : 'The issue raised by this essay title is widely discussed among college students today. Some people support the idea, while others express doubts.';
    const paragraphs = [
      `${opening} ${stance.en} ${theme.intro}`,
      `To begin with, ${theme.point1} ${theme.example} In addition, ${theme.point2}`,
      `Admittedly, ${theme.counter} ${theme.rebuttal} In conclusion, ${theme.conclusion}`,
    ];
    const essay = paragraphs.join('\n\n');
    const zh = ESSAY_THEME_ZH[key] || ESSAY_THEME_ZH.generic;
    const openingZh = isEnglishTitle
      ? `“${cleanTitle}”这一问题在大学生中引起广泛讨论。有人支持这一观点，也有人表示怀疑。`
      : '这道作文题目所反映的问题在大学生中引起广泛讨论。有人支持这一观点，也有人表示怀疑。';
    const paragraphsZh = [
      `${openingZh}${stance.zh}${zh.intro}`,
      `首先，${zh.point1}${zh.example}此外，${zh.point2}`,
      `诚然，${zh.counter}然而，${zh.rebuttal}总之，${zh.conclusion}`,
    ].map((item) => toSimplifiedChinese(item));
    const essayZh = toSimplifiedChinese(paragraphsZh.join('\n\n'));
    return {
      title: cleanTitle,
      themeKey: key,
      themeLabel: theme.label,
      angleZh: theme.angleZh,
      taskType,
      stanceZh: stance.zh,
      keywords,
      outline: [
        { stage: '开头点题', detail: `用题目引出争议，说明文章要讨论的核心问题，并用一句话亮明立场：${stance.zh}`, starter: '... is widely discussed among college students today. From my perspective, ...' },
        { stage: '主体论证一', detail: '先写最直接的理由，再补一个具体例子，避免只喊口号。', starter: 'To begin with, ... For example, ...' },
        { stage: '主体论证二', detail: '补充第二个理由，并用让步转折回应反方，体现全面思考。', starter: 'In addition, ... Admittedly, ... However, ...' },
        { stage: '结尾收束', detail: '用结论性表达重申观点，并给出建议、呼吁或长期判断。', starter: 'In conclusion, ... Therefore, ...' },
      ],
      vocab: theme.vocab,
      paragraphs,
      essay,
      paragraphsZh,
      essayZh,
      wordCount: countEnglishWords(essay),
      guidance: userContent && countEnglishWords(userContent) >= 12
        ? '范文是独立成文的参考稿，已经参考你正文呈现的主题方向；考试时请把例子替换为贴合题目和自身经历的内容，不要整篇照抄。'
        : '范文根据题目独立生成，用于学习审题、篇章结构和四级表达；考试时请结合真实论据进行改写。',
    };
  }

  const ZH_TS_CHARS = {"㑮":"𫝈","㑯":"㑔","㑳":"㑇","㑶":"㐹","㒓":"𠉂","㓄":"𪠟","㓨":"刾","㔋":"𪟎","㖮":"𪠵","㗲":"𠵾","㗿":"𪡛","㘉":"𠰱","㘓":"𪢌","㘔":"𫬐","㘚":"㘎","㛝":"𫝦","㜄":"㚯","㜏":"㛣","㜐":"𫝧","㜗":"𡞋","㜢":"𡞱","㜷":"𡝠","㞞":"𪨊","㟺":"𪩇","㠏":"㟆","㠣":"𫵷","㢗":"𪪑","㢝":"𢋈","㥮":"㤘","㦎":"𢛯","㦛":"𢗓","㦞":"𪫷","㨻":"𪮃","㩋":"𪮋","㩜":"㨫","㩳":"㧐","㩵":"擜","㪎":"𪯋","㯤":"𣘐","㰙":"𣗙","㵗":"𣳆","㵾":"𪷍","㶆":"𫞛","㷍":"𤆢","㷿":"𤈷","㸇":"𤎺","㹽":"𫞣","㺏":"𤠋","㺜":"𪺻","㻶":"𪼋","㿖":"𪽮","㿗":"𤻊","㿧":"𤽯","䀉":"𥁢","䀹":"𥅴","䁪":"𥇢","䁻":"䀥","䂎":"𥎝","䃮":"鿎","䅐":"𫀨","䅳":"𫀬","䆉":"𫁂","䉑":"𫁲","䉙":"𥬀","䉬":"𫂈","䉲":"𥮜","䉶":"𫁷","䊭":"𥺅","䊷":"䌶","䊺":"𫄚","䋃":"𫄜","䋔":"𫄞","䋙":"䌺","䋚":"䌻","䋦":"𫄩","䋹":"䌿","䋻":"䌾","䋼":"𫄮","䋿":"𦈓","䌈":"𦈖","䌋":"𦈘","䌖":"𦈜","䌝":"𦈟","䌟":"𦈞","䌥":"𦈠","䌰":"𦈙","䍤":"𫅅","䍦":"䍠","䍽":"𦍠","䎙":"𫅭","䎱":"䎬","䓣":"𬜯","䕤":"𫟕","䕳":"𦰴","䖅":"𫟑","䗅":"𫊪","䗿":"𧉞","䙔":"𫋲","䙡":"䙌","䙱":"𧜭","䚩":"𫌯","䛄":"𫍠","䛳":"𫍫","䜀":"䜧","䜖":"𫟢","䝭":"𫎧","䝻":"𧹕","䝼":"䞍","䞈":"𧹑","䞋":"𫎪","䞓":"𫎭","䟃":"𫎺","䟆":"𫎳","䟐":"𫎱","䠆":"𫏃","䠱":"𨅛","䡐":"𫟤","䡩":"𫟥","䡵":"𫟦","䢨":"𨑹","䤤":"𫟺","䥄":"𫠀","䥇":"䦂","䥑":"鿏","䥕":"𬭯","䥗":"𫔋","䥩":"𨱖","䥯":"𫔆","䥱":"䥾","䦘":"𨸄","䦛":"䦶","䦟":"䦷","䦯":"𫔵","䦳":"𨷿","䧢":"𨸟","䪊":"𫖅","䪏":"𩏼","䪗":"𩐀","䪘":"𩏿","䪴":"𫖫","䪾":"𫖬","䫀":"𫖱","䫂":"𫖰","䫟":"𫖲","䫴":"𩖗","䫶":"𫖺","䫻":"𫗇","䫾":"𫠈","䬓":"𫗊","䬘":"𩙮","䬝":"𩙯","䬞":"𩙧","䬧":"𫗟","䭀":"𩠇","䭃":"𩠈","䭑":"𫗱","䭔":"𫗰","䭿":"𩧭","䮄":"𫠊","䮝":"𩧰","䮞":"𩨁","䮠":"𩧿","䮫":"𩨇","䮰":"𫘮","䮳":"𩨏","䮾":"𩧪","䯀":"䯅","䯤":"𩩈","䰾":"鲃","䱀":"𫚐","䱁":"𫚏","䱙":"𩾈","䱧":"𫚠","䱬":"𩾊","䱰":"𩾋","䱷":"䲣","䱸":"𫠑","䱽":"䲝","䲁":"鳚","䲅":"𫚜","䲖":"𩾂","䲘":"鳤","䲰":"𪉂","䳜":"𫛬","䳢":"𫛰","䳤":"𫛮","䳧":"𫛺","䳫":"𫛼","䴉":"鹮","䴋":"𫜅","䴬":"𪎈","䴱":"𫜒","䴴":"𪎋","䴽":"𫜔","䵳":"𪑅","䵴":"𫜙","䶕":"𫜨","䶲":"𫜳","丟":"丢","並":"并","乾":"干","亂":"乱","亙":"亘","亞":"亚","佇":"伫","佈":"布","佔":"占","併":"并","來":"来","侖":"仑","侶":"侣","侷":"局","俁":"俣","係":"系","俓":"𠇹","俔":"伣","俠":"侠","俥":"伡","俬":"私","倀":"伥","倆":"俩","倈":"俫","倉":"仓","個":"个","們":"们","倖":"幸","倫":"伦","倲":"㑈","偉":"伟","偑":"㐽","側":"侧","偵":"侦","偽":"伪","傌":"㐷","傑":"杰","傖":"伧","傘":"伞","備":"备","傢":"家","傭":"佣","傯":"偬","傳":"传","傴":"伛","債":"债","傷":"伤","傾":"倾","僂":"偻","僅":"仅","僉":"佥","僑":"侨","僕":"仆","僞":"伪","僤":"𫢸","僥":"侥","僨":"偾","僱":"雇","價":"价","儀":"仪","儁":"俊","儂":"侬","億":"亿","儈":"侩","儉":"俭","儎":"傤","儐":"傧","儔":"俦","儕":"侪","儘":"尽","償":"偿","儣":"𠆲","優":"优","儭":"𠋆","儲":"储","儷":"俪","儸":"㑩","儺":"傩","儻":"傥","儼":"俨","兇":"凶","兌":"兑","兒":"儿","兗":"兖","內":"内","兩":"两","冊":"册","冑":"胄","冪":"幂","凈":"净","凍":"冻","凙":"𪞝","凜":"凛","凱":"凯","別":"别","刪":"删","剄":"刭","則":"则","剋":"克","剎":"刹","剗":"刬","剛":"刚","剝":"剥","剮":"剐","剴":"剀","創":"创","剷":"铲","剾":"𠛅","劃":"划","劇":"剧","劉":"刘","劊":"刽","劌":"刿","劍":"剑","劏":"㓥","劑":"剂","劚":"㔉","勁":"劲","勑":"𠡠","動":"动","務":"务","勛":"勋","勝":"胜","勞":"劳","勢":"势","勣":"𪟝","勩":"勚","勱":"劢","勳":"勋","勵":"励","勸":"劝","勻":"匀","匭":"匦","匯":"汇","匱":"匮","區":"区","協":"协","卹":"恤","卻":"却","卽":"即","厙":"厍","厠":"厕","厤":"历","厭":"厌","厲":"厉","厴":"厣","參":"参","叄":"叁","叢":"丛","吒":"咤","吳":"吴","吶":"呐","呂":"吕","咼":"呙","員":"员","哯":"𠯟","唄":"呗","唓":"𪠳","唸":"念","問":"问","啓":"启","啞":"哑","啟":"启","啢":"唡","喎":"㖞","喚":"唤","喪":"丧","喫":"吃","喬":"乔","單":"单","喲":"哟","嗆":"呛","嗇":"啬","嗊":"唝","嗎":"吗","嗚":"呜","嗩":"唢","嗰":"𠮶","嗶":"哔","嗹":"𪡏","嘆":"叹","嘍":"喽","嘓":"啯","嘔":"呕","嘖":"啧","嘗":"尝","嘜":"唛","嘩":"哗","嘪":"𪡃","嘮":"唠","嘯":"啸","嘰":"叽","嘳":"𪡞","嘵":"哓","嘸":"呒","嘺":"𪡀","嘽":"啴","噁":"恶","噅":"𠯠","噓":"嘘","噚":"㖊","噝":"咝","噞":"𪡋","噠":"哒","噥":"哝","噦":"哕","噯":"嗳","噲":"哙","噴":"喷","噸":"吨","噹":"当","嚀":"咛","嚇":"吓","嚌":"哜","嚐":"尝","嚕":"噜","嚙":"啮","嚛":"𪠸","嚥":"咽","嚦":"呖","嚧":"𠰷","嚨":"咙","嚮":"向","嚲":"亸","嚳":"喾","嚴":"严","嚶":"嘤","嚽":"𪢕","囀":"啭","囁":"嗫","囂":"嚣","囃":"𠱞","囅":"冁","囈":"呓","囉":"啰","囌":"苏","囑":"嘱","囒":"𪢠","囪":"囱","圇":"囵","國":"国","圍":"围","園":"园","圓":"圆","圖":"图","團":"团","圞":"𪢮","垻":"坝","埡":"垭","埨":"𫭢","埬":"𪣆","埰":"采","執":"执","堅":"坚","堊":"垩","堖":"垴","堚":"𪣒","堝":"埚","堯":"尧","報":"报","場":"场","塊":"块","塋":"茔","塏":"垲","塒":"埘","塗":"涂","塚":"冢","塢":"坞","塤":"埙","塵":"尘","塸":"𫭟","塹":"堑","塿":"𪣻","墊":"垫","墜":"坠","墠":"𫮃","墮":"堕","墰":"坛","墲":"𪢸","墳":"坟","墶":"垯","墻":"墙","墾":"垦","壇":"坛","壈":"𡒄","壋":"垱","壎":"埙","壓":"压","壗":"𡋤","壘":"垒","壙":"圹","壚":"垆","壜":"坛","壞":"坏","壟":"垄","壠":"垅","壢":"坜","壣":"𪤚","壩":"坝","壪":"塆","壯":"壮","壺":"壶","壼":"壸","壽":"寿","夠":"够","夢":"梦","夥":"伙","夾":"夹","奐":"奂","奧":"奥","奩":"奁","奪":"夺","奬":"奖","奮":"奋","奼":"姹","妝":"妆","姍":"姗","姦":"奸","娙":"𫰛","娛":"娱","婁":"娄","婡":"𫝫","婦":"妇","婭":"娅","媈":"𫝨","媧":"娲","媯":"妫","媰":"㛀","媼":"媪","媽":"妈","嫋":"袅","嫗":"妪","嫵":"妩","嫺":"娴","嫻":"娴","嫿":"婳","嬀":"妫","嬃":"媭","嬇":"𫝬","嬈":"娆","嬋":"婵","嬌":"娇","嬙":"嫱","嬡":"嫒","嬣":"𪥰","嬤":"嬷","嬦":"𫝩","嬪":"嫔","嬰":"婴","嬸":"婶","嬻":"𪥿","孃":"娘","孄":"𫝮","孆":"𫝭","孇":"𪥫","孋":"㛤","孌":"娈","孎":"𡠟","孫":"孙","學":"学","孻":"𡥧","孾":"𪧀","孿":"孪","宮":"宫","寀":"采","寠":"𪧘","寢":"寝","實":"实","寧":"宁","審":"审","寫":"写","寬":"宽","寵":"宠","寶":"宝","將":"将","專":"专","尋":"寻","對":"对","導":"导","尷":"尴","屆":"届","屍":"尸","屓":"屃","屜":"屉","屢":"屡","層":"层","屨":"屦","屩":"𪨗","屬":"属","岡":"冈","峯":"峰","峴":"岘","島":"岛","峽":"峡","崍":"崃","崑":"昆","崗":"岗","崙":"仑","崢":"峥","崬":"岽","嵐":"岚","嵗":"岁","嵼":"𡶴","嵽":"𫶇","嵾":"㟥","嶁":"嵝","嶄":"崭","嶇":"岖","嶈":"𡺃","嶔":"嵚","嶗":"崂","嶘":"𡺄","嶠":"峤","嶢":"峣","嶧":"峄","嶨":"峃","嶮":"崄","嶸":"嵘","嶹":"𫝵","嶺":"岭","嶼":"屿","嶽":"岳","巊":"𪩎","巋":"岿","巒":"峦","巔":"巅","巖":"岩","巗":"𪨷","巘":"𪩘","巰":"巯","巹":"卺","帥":"帅","師":"师","帳":"帐","帶":"带","幀":"帧","幃":"帏","幓":"㡎","幗":"帼","幘":"帻","幝":"𪩷","幟":"帜","幣":"币","幩":"𪩸","幫":"帮","幬":"帱","幹":"干","幾":"几","庫":"库","廁":"厕","廂":"厢","廄":"厩","廈":"厦","廎":"庼","廕":"荫","廚":"厨","廝":"厮","廞":"𫷷","廟":"庙","廠":"厂","廡":"庑","廢":"废","廣":"广","廧":"𪪞","廩":"廪","廬":"庐","廳":"厅","弒":"弑","弔":"吊","弳":"弪","張":"张","強":"强","彃":"𪪼","彄":"𫸩","彆":"别","彈":"弹","彌":"弥","彎":"弯","彔":"录","彙":"汇","彠":"彟","彥":"彦","彫":"雕","彲":"彨","彿":"佛","後":"后","徑":"径","從":"从","徠":"徕","復":"复","徵":"征","徹":"彻","徿":"𪫌","恆":"恒","恥":"耻","悅":"悦","悞":"悮","悵":"怅","悶":"闷","悽":"凄","惡":"恶","惱":"恼","惲":"恽","惻":"恻","愛":"爱","愜":"惬","愨":"悫","愴":"怆","愷":"恺","愻":"𢙏","愾":"忾","慄":"栗","態":"态","慍":"愠","慘":"惨","慚":"惭","慟":"恸","慣":"惯","慤":"悫","慪":"怄","慫":"怂","慮":"虑","慳":"悭","慶":"庆","慺":"㥪","慼":"戚","慾":"欲","憂":"忧","憊":"惫","憐":"怜","憑":"凭","憒":"愦","憖":"慭","憚":"惮","憢":"𢙒","憤":"愤","憫":"悯","憮":"怃","憲":"宪","憶":"忆","憸":"𪫺","憹":"𢙐","懀":"𢙓","懇":"恳","應":"应","懌":"怿","懍":"懔","懎":"𢠁","懞":"蒙","懟":"怼","懣":"懑","懤":"㤽","懨":"恹","懲":"惩","懶":"懒","懷":"怀","懸":"悬","懺":"忏","懼":"惧","懾":"慑","戀":"恋","戇":"戆","戔":"戋","戧":"戗","戩":"戬","戰":"战","戱":"戯","戲":"戏","戶":"户","拋":"抛","挩":"捝","挱":"挲","挾":"挟","捨":"舍","捫":"扪","捱":"挨","捲":"卷","掃":"扫","掄":"抡","掆":"㧏","掗":"挜","掙":"挣","掚":"𪭵","掛":"挂","採":"采","揀":"拣","揚":"扬","換":"换","揮":"挥","揯":"搄","損":"损","搖":"摇","搗":"捣","搵":"揾","搶":"抢","摋":"𢫬","摐":"𪭢","摑":"掴","摜":"掼","摟":"搂","摯":"挚","摳":"抠","摶":"抟","摺":"折","摻":"掺","撈":"捞","撊":"𪭾","撏":"挦","撐":"撑","撓":"挠","撝":"㧑","撟":"挢","撣":"掸","撥":"拨","撧":"𪮖","撫":"抚","撲":"扑","撳":"揿","撻":"挞","撾":"挝","撿":"捡","擁":"拥","擄":"掳","擇":"择","擊":"击","擋":"挡","擓":"㧟","擔":"担","據":"据","擟":"𪭧","擠":"挤","擣":"捣","擫":"𢬍","擬":"拟","擯":"摈","擰":"拧","擱":"搁","擲":"掷","擴":"扩","擷":"撷","擺":"摆","擻":"擞","擼":"撸","擽":"㧰","擾":"扰","攄":"摅","攆":"撵","攋":"𪮶","攏":"拢","攔":"拦","攖":"撄","攙":"搀","攛":"撺","攜":"携","攝":"摄","攢":"攒","攣":"挛","攤":"摊","攪":"搅","攬":"揽","敎":"教","敓":"敚","敗":"败","敘":"叙","敵":"敌","數":"数","斂":"敛","斃":"毙","斅":"𢽾","斆":"敩","斕":"斓","斬":"斩","斷":"断","斸":"𣃁","於":"于","旂":"旗","旣":"既","昇":"升","時":"时","晉":"晋","晛":"𬀪","晝":"昼","暈":"晕","暉":"晖","暐":"𬀩","暘":"旸","暢":"畅","暫":"暂","曄":"晔","曆":"历","曇":"昙","曉":"晓","曊":"𪰶","曏":"向","曖":"暧","曠":"旷","曥":"𣆐","曨":"昽","曬":"晒","書":"书","會":"会","朥":"𦛨","朧":"胧","朮":"术","東":"东","枴":"拐","柵":"栅","柺":"拐","査":"查","桱":"𣐕","桿":"杆","梔":"栀","梖":"𪱷","梘":"枧","梜":"𬂩","條":"条","梟":"枭","梲":"棁","棄":"弃","棊":"棋","棖":"枨","棗":"枣","棟":"栋","棡":"㭎","棧":"栈","棲":"栖","棶":"梾","椏":"桠","椲":"㭏","楇":"𣒌","楊":"杨","楓":"枫","楨":"桢","業":"业","極":"极","榘":"矩","榦":"干","榪":"杩","榮":"荣","榲":"榅","榿":"桤","構":"构","槍":"枪","槓":"杠","槤":"梿","槧":"椠","槨":"椁","槫":"𣏢","槮":"椮","槳":"桨","槶":"椢","槼":"椝","樁":"桩","樂":"乐","樅":"枞","樑":"梁","樓":"楼","標":"标","樞":"枢","樠":"𣗊","樢":"㭤","樣":"样","樤":"𣔌","樧":"榝","樫":"㭴","樳":"桪","樸":"朴","樹":"树","樺":"桦","樿":"椫","橈":"桡","橋":"桥","機":"机","橢":"椭","橫":"横","橯":"𣓿","檁":"檩","檉":"柽","檔":"档","檜":"桧","檟":"槚","檢":"检","檣":"樯","檭":"𣘴","檮":"梼","檯":"台","檳":"槟","檵":"𪲛","檸":"柠","檻":"槛","櫃":"柜","櫅":"𪲎","櫍":"𬃊","櫓":"橹","櫚":"榈","櫛":"栉","櫝":"椟","櫞":"橼","櫟":"栎","櫠":"𪲮","櫥":"橱","櫧":"槠","櫨":"栌","櫪":"枥","櫫":"橥","櫬":"榇","櫱":"蘖","櫳":"栊","櫸":"榉","櫻":"樱","欄":"栏","欅":"榉","欇":"𪳍","權":"权","欍":"𣐤","欏":"椤","欐":"𪲔","欑":"𪴙","欒":"栾","欓":"𣗋","欖":"榄","欘":"𣚚","欞":"棂","欽":"钦","歎":"叹","歐":"欧","歟":"欤","歡":"欢","歲":"岁","歷":"历","歸":"归","歿":"殁","殘":"残","殞":"殒","殢":"𣨼","殤":"殇","殨":"㱮","殫":"殚","殭":"僵","殮":"殓","殯":"殡","殰":"㱩","殲":"歼","殺":"杀","殻":"壳","殼":"壳","毀":"毁","毆":"殴","毊":"𪵑","毿":"毵","氂":"牦","氈":"毡","氌":"氇","氣":"气","氫":"氢","氬":"氩","氭":"𣱝","氳":"氲","氾":"泛","汎":"泛","汙":"污","決":"决","沒":"没","沖":"冲","況":"况","泝":"溯","洩":"泄","洶":"汹","浹":"浃","浿":"𬇙","涇":"泾","涗":"涚","涼":"凉","淒":"凄","淚":"泪","淥":"渌","淨":"净","淩":"凌","淪":"沦","淵":"渊","淶":"涞","淺":"浅","渙":"涣","減":"减","渢":"沨","渦":"涡","測":"测","渾":"浑","湊":"凑","湋":"𣲗","湞":"浈","湧":"涌","湯":"汤","溈":"沩","準":"准","溝":"沟","溡":"𪶄","溫":"温","溮":"浉","溳":"涢","溼":"湿","滄":"沧","滅":"灭","滌":"涤","滎":"荥","滙":"汇","滬":"沪","滯":"滞","滲":"渗","滷":"卤","滸":"浒","滻":"浐","滾":"滚","滿":"满","漁":"渔","漊":"溇","漍":"𬇹","漚":"沤","漢":"汉","漣":"涟","漬":"渍","漲":"涨","漵":"溆","漸":"渐","漿":"浆","潁":"颍","潑":"泼","潔":"洁","潕":"𣲘","潙":"沩","潚":"㴋","潛":"潜","潣":"𫞗","潤":"润","潯":"浔","潰":"溃","潷":"滗","潿":"涠","澀":"涩","澅":"𣶩","澆":"浇","澇":"涝","澐":"沄","澗":"涧","澠":"渑","澤":"泽","澦":"滪","澩":"泶","澫":"𬇕","澬":"𫞚","澮":"浍","澱":"淀","澾":"㳠","濁":"浊","濃":"浓","濄":"㳡","濆":"𣸣","濕":"湿","濘":"泞","濚":"溁","濛":"蒙","濜":"浕","濟":"济","濤":"涛","濧":"㳔","濫":"滥","濰":"潍","濱":"滨","濺":"溅","濼":"泺","濾":"滤","濿":"𪵱","瀂":"澛","瀃":"𣽷","瀅":"滢","瀆":"渎","瀇":"㲿","瀉":"泻","瀋":"沈","瀏":"浏","瀕":"濒","瀘":"泸","瀝":"沥","瀟":"潇","瀠":"潆","瀦":"潴","瀧":"泷","瀨":"濑","瀰":"弥","瀲":"潋","瀾":"澜","灃":"沣","灄":"滠","灍":"𫞝","灑":"洒","灒":"𪷽","灕":"漓","灘":"滩","灙":"𣺼","灝":"灏","灡":"㳕","灣":"湾","灤":"滦","灧":"滟","灩":"滟","災":"灾","為":"为","烏":"乌","烴":"烃","無":"无","煇":"𪸩","煉":"炼","煒":"炜","煙":"烟","煢":"茕","煥":"焕","煩":"烦","煬":"炀","煱":"㶽","熂":"𪸕","熅":"煴","熉":"𤈶","熌":"𤇄","熒":"荧","熓":"𤆡","熗":"炝","熚":"𤇹","熡":"𤋏","熰":"𬉼","熱":"热","熲":"颎","熾":"炽","燀":"𬊤","燁":"烨","燈":"灯","燉":"炖","燒":"烧","燖":"𬊈","燙":"烫","燜":"焖","營":"营","燦":"灿","燬":"毁","燭":"烛","燴":"烩","燶":"㶶","燻":"熏","燼":"烬","燾":"焘","爃":"𫞡","爄":"𤇃","爇":"𦶟","爍":"烁","爐":"炉","爖":"𤇭","爛":"烂","爥":"𪹳","爧":"𫞠","爭":"争","爲":"为","爺":"爷","爾":"尔","牀":"床","牆":"墙","牘":"牍","牽":"牵","犖":"荦","犛":"牦","犞":"𪺭","犢":"犊","犧":"牺","狀":"状","狹":"狭","狽":"狈","猌":"𪺽","猙":"狰","猶":"犹","猻":"狲","獁":"犸","獃":"呆","獄":"狱","獅":"狮","獊":"𪺷","獎":"奖","獨":"独","獩":"𤞃","獪":"狯","獫":"猃","獮":"狝","獰":"狞","獱":"㺍","獲":"获","獵":"猎","獷":"犷","獸":"兽","獺":"獭","獻":"献","獼":"猕","玀":"猡","玁":"𤞤","珼":"𫞥","現":"现","琱":"雕","琺":"珐","琿":"珲","瑋":"玮","瑒":"玚","瑣":"琐","瑤":"瑶","瑩":"莹","瑪":"玛","瑲":"玱","瑻":"𪻲","瑽":"𪻐","璉":"琏","璊":"𫞩","璕":"𬍤","璗":"𬍡","璝":"𪻺","璡":"琎","璣":"玑","璦":"瑷","璫":"珰","璯":"㻅","環":"环","璵":"玙","璸":"瑸","璼":"𫞨","璽":"玺","璾":"𫞦","璿":"璇","瓄":"𪻨","瓅":"𬍛","瓊":"琼","瓏":"珑","瓔":"璎","瓕":"𤦀","瓚":"瓒","瓛":"𤩽","甌":"瓯","甕":"瓮","產":"产","産":"产","甦":"苏","甯":"宁","畝":"亩","畢":"毕","畫":"画","異":"异","畵":"画","當":"当","畼":"𪽈","疇":"畴","疊":"叠","痙":"痉","痠":"酸","痮":"𪽪","痾":"疴","瘂":"痖","瘋":"疯","瘍":"疡","瘓":"痪","瘞":"瘗","瘡":"疮","瘧":"疟","瘮":"瘆","瘱":"𪽷","瘲":"疭","瘺":"瘘","瘻":"瘘","療":"疗","癆":"痨","癇":"痫","癉":"瘅","癐":"𤶊","癒":"愈","癘":"疠","癟":"瘪","癡":"痴","癢":"痒","癤":"疖","癥":"症","癧":"疬","癩":"癞","癬":"癣","癭":"瘿","癮":"瘾","癰":"痈","癱":"瘫","癲":"癫","發":"发","皁":"皂","皚":"皑","皟":"𤾀","皰":"疱","皸":"皲","皺":"皱","盃":"杯","盜":"盗","盞":"盏","盡":"尽","監":"监","盤":"盘","盧":"卢","盨":"𪾔","盪":"荡","眝":"𪾣","眞":"真","眥":"眦","眾":"众","睍":"𪾢","睏":"困","睜":"睁","睞":"睐","瞘":"眍","瞜":"䁖","瞞":"瞒","瞤":"𥆧","瞶":"瞆","瞼":"睑","矇":"蒙","矉":"𪾸","矑":"𪾦","矓":"眬","矚":"瞩","矯":"矫","硃":"朱","硜":"硁","硤":"硖","硨":"砗","硯":"砚","碕":"埼","碙":"𥐻","碩":"硕","碭":"砀","碸":"砜","確":"确","碼":"码","碽":"䂵","磑":"硙","磚":"砖","磠":"硵","磣":"碜","磧":"碛","磯":"矶","磽":"硗","磾":"䃅","礄":"硚","礆":"硷","礎":"础","礐":"𬒈","礒":"𥐟","礙":"碍","礦":"矿","礪":"砺","礫":"砾","礬":"矾","礮":"𪿫","礱":"砻","祕":"秘","祿":"禄","禍":"祸","禎":"祯","禕":"祎","禡":"祃","禦":"御","禪":"禅","禮":"礼","禰":"祢","禱":"祷","禿":"秃","秈":"籼","稅":"税","稈":"秆","稏":"䅉","稜":"棱","稟":"禀","種":"种","稱":"称","穀":"谷","穇":"䅟","穌":"稣","積":"积","穎":"颖","穠":"秾","穡":"穑","穢":"秽","穩":"稳","穫":"获","穭":"穞","窩":"窝","窪":"洼","窮":"穷","窯":"窑","窵":"窎","窶":"窭","窺":"窥","竄":"窜","竅":"窍","竇":"窦","竈":"灶","竊":"窃","竚":"𥩟","竪":"竖","竱":"𫁟","競":"竞","筆":"笔","筍":"笋","筧":"笕","筴":"䇲","箇":"个","箋":"笺","箏":"筝","節":"节","範":"范","築":"筑","篋":"箧","篔":"筼","篘":"𥬠","篠":"筿","篢":"𬕂","篤":"笃","篩":"筛","篳":"筚","篸":"𥮾","簀":"箦","簂":"𫂆","簍":"篓","簑":"蓑","簞":"箪","簡":"简","簢":"𫂃","簣":"篑","簫":"箫","簹":"筜","簽":"签","簾":"帘","籃":"篮","籅":"𥫣","籋":"𥬞","籌":"筹","籔":"䉤","籙":"箓","籛":"篯","籜":"箨","籟":"籁","籠":"笼","籤":"签","籩":"笾","籪":"簖","籬":"篱","籮":"箩","籲":"吁","粵":"粤","糉":"粽","糝":"糁","糞":"粪","糧":"粮","糰":"团","糲":"粝","糴":"籴","糶":"粜","糹":"纟","糺":"𫄙","糾":"纠","紀":"纪","紂":"纣","紃":"𬘓","約":"约","紅":"红","紆":"纡","紇":"纥","紈":"纨","紉":"纫","紋":"纹","納":"纳","紐":"纽","紓":"纾","純":"纯","紕":"纰","紖":"纼","紗":"纱","紘":"纮","紙":"纸","級":"级","紛":"纷","紜":"纭","紝":"纴","紞":"𬘘","紟":"𫄛","紡":"纺","紬":"䌷","紮":"扎","細":"细","紱":"绂","紲":"绁","紳":"绅","紵":"纻","紹":"绍","紺":"绀","紼":"绋","紿":"绐","絀":"绌","絁":"𫄟","終":"终","絃":"弦","組":"组","絅":"䌹","絆":"绊","絍":"𫟃","絎":"绗","結":"结","絕":"绝","絙":"𫄠","絛":"绦","絝":"绔","絞":"绞","絡":"络","絢":"绚","絥":"𫄢","給":"给","絧":"𫄡","絨":"绒","絪":"𬘡","絰":"绖","統":"统","絲":"丝","絳":"绛","絶":"绝","絹":"绢","絺":"𫄨","綀":"𦈌","綁":"绑","綃":"绡","綄":"𬘫","綆":"绠","綇":"𦈋","綈":"绨","綉":"绣","綋":"𫟄","綌":"绤","綎":"𬘩","綏":"绥","綐":"䌼","綑":"捆","經":"经","綖":"𫄧","綜":"综","綝":"𬘭","綞":"缍","綟":"𫄫","綠":"绿","綡":"𫟅","綢":"绸","綣":"绻","綧":"𬘯","綪":"𬘬","綫":"线","綬":"绶","維":"维","綯":"绹","綰":"绾","綱":"纲","網":"网","綳":"绷","綴":"缀","綵":"彩","綸":"纶","綹":"绺","綺":"绮","綻":"绽","綽":"绰","綾":"绫","綿":"绵","緄":"绲","緇":"缁","緊":"紧","緋":"绯","緍":"𦈏","緑":"绿","緒":"绪","緓":"绬","緔":"绱","緗":"缃","緘":"缄","緙":"缂","線":"线","緝":"缉","緞":"缎","緟":"𫟆","締":"缔","緡":"缗","緣":"缘","緤":"𫄬","緦":"缌","編":"编","緩":"缓","緬":"缅","緮":"𫄭","緯":"纬","緰":"𦈕","緱":"缑","緲":"缈","練":"练","緶":"缏","緷":"𦈉","緸":"𦈑","緹":"缇","緻":"致","緼":"缊","縈":"萦","縉":"缙","縊":"缢","縋":"缒","縍":"𫄰","縎":"𦈔","縐":"绉","縑":"缣","縕":"缊","縗":"缞","縛":"缚","縝":"缜","縞":"缟","縟":"缛","縣":"县","縧":"绦","縫":"缝","縬":"𦈚","縭":"缡","縮":"缩","縯":"𬙂","縰":"𫄳","縱":"纵","縲":"缧","縳":"䌸","縴":"纤","縵":"缦","縶":"絷","縷":"缕","縸":"𫄲","縹":"缥","縺":"𦈐","總":"总","績":"绩","繂":"𫄴","繃":"绷","繅":"缫","繆":"缪","繈":"𫄶","繏":"𦈝","繐":"𰬸","繒":"缯","繓":"𦈛","織":"织","繕":"缮","繚":"缭","繞":"绕","繟":"𦈎","繡":"绣","繢":"缋","繨":"𫄤","繩":"绳","繪":"绘","繫":"系","繬":"𫄱","繭":"茧","繮":"缰","繯":"缳","繰":"缲","繳":"缴","繶":"𫄷","繷":"𫄣","繸":"䍁","繹":"绎","繻":"𦈡","繼":"继","繽":"缤","繾":"缱","繿":"䍀","纁":"𫄸","纆":"𬙊","纇":"颣","纈":"缬","纊":"纩","續":"续","纍":"累","纏":"缠","纓":"缨","纔":"才","纕":"𬙋","纖":"纤","纗":"𫄹","纘":"缵","纚":"𫄥","纜":"缆","缽":"钵","罃":"䓨","罈":"坛","罌":"罂","罎":"坛","罰":"罚","罵":"骂","罷":"罢","羅":"罗","羆":"罴","羈":"羁","羋":"芈","羣":"群","羥":"羟","羨":"羡","義":"义","羵":"𫅗","羶":"膻","習":"习","翫":"玩","翬":"翚","翹":"翘","翽":"翙","耬":"耧","耮":"耢","聖":"圣","聞":"闻","聯":"联","聰":"聪","聲":"声","聳":"耸","聵":"聩","聶":"聂","職":"职","聹":"聍","聻":"𫆏","聽":"听","聾":"聋","肅":"肃","脅":"胁","脈":"脉","脛":"胫","脣":"唇","脥":"𣍰","脩":"修","脫":"脱","脹":"胀","腎":"肾","腖":"胨","腡":"脶","腦":"脑","腪":"𣍯","腫":"肿","腳":"脚","腸":"肠","膃":"腽","膕":"腘","膚":"肤","膞":"䏝","膠":"胶","膢":"𦝼","膩":"腻","膹":"𪱥","膽":"胆","膾":"脍","膿":"脓","臉":"脸","臍":"脐","臏":"膑","臗":"𣎑","臘":"腊","臚":"胪","臟":"脏","臠":"脔","臢":"臜","臥":"卧","臨":"临","臺":"台","與":"与","興":"兴","舉":"举","舊":"旧","舘":"馆","艙":"舱","艣":"𫇛","艤":"舣","艦":"舰","艫":"舻","艱":"艰","艷":"艳","芻":"刍","苧":"苎","茲":"兹","荊":"荆","莊":"庄","莖":"茎","莢":"荚","莧":"苋","菕":"𰰨","華":"华","菴":"庵","菸":"烟","萇":"苌","萊":"莱","萬":"万","萴":"荝","萵":"莴","葉":"叶","葒":"荭","葝":"𫈎","葤":"荮","葦":"苇","葯":"药","葷":"荤","蒍":"𫇭","蒐":"搜","蒓":"莼","蒔":"莳","蒕":"蒀","蒞":"莅","蒭":"𫇴","蒼":"苍","蓀":"荪","蓆":"席","蓋":"盖","蓧":"𦰏","蓮":"莲","蓯":"苁","蓴":"莼","蓽":"荜","蔄":"𬜬","蔔":"卜","蔘":"参","蔞":"蒌","蔣":"蒋","蔥":"葱","蔦":"茑","蔭":"荫","蔯":"𫈟","蔿":"𫇭","蕁":"荨","蕆":"蒇","蕎":"荞","蕒":"荬","蕓":"芸","蕕":"莸","蕘":"荛","蕝":"𫈵","蕢":"蒉","蕩":"荡","蕪":"芜","蕭":"萧","蕳":"𫈉","蕷":"蓣","蕽":"𫇽","薀":"蕰","薆":"𫉁","薈":"荟","薊":"蓟","薌":"芗","薑":"姜","薔":"蔷","薘":"荙","薟":"莶","薦":"荐","薩":"萨","薳":"䓕","薴":"苧","薵":"䓓","薹":"苔","薺":"荠","藍":"蓝","藎":"荩","藝":"艺","藥":"药","藪":"薮","藭":"䓖","藴":"蕴","藶":"苈","藷":"𫉄","藹":"蔼","藺":"蔺","蘀":"萚","蘄":"蕲","蘆":"芦","蘇":"苏","蘊":"蕴","蘋":"苹","蘚":"藓","蘞":"蔹","蘟":"𦻕","蘢":"茏","蘭":"兰","蘺":"蓠","蘿":"萝","虆":"蔂","虉":"𬟁","處":"处","虛":"虚","虜":"虏","號":"号","虧":"亏","虯":"虬","蛺":"蛱","蛻":"蜕","蜆":"蚬","蝀":"𬟽","蝕":"蚀","蝟":"猬","蝦":"虾","蝨":"虱","蝸":"蜗","螄":"蛳","螞":"蚂","螢":"萤","螮":"䗖","螻":"蝼","螿":"螀","蟂":"𫋇","蟄":"蛰","蟈":"蝈","蟎":"螨","蟘":"𫋌","蟜":"𫊸","蟣":"虮","蟬":"蝉","蟯":"蛲","蟲":"虫","蟳":"𫊻","蟶":"蛏","蟻":"蚁","蠀":"𧏗","蠁":"蚃","蠅":"蝇","蠆":"虿","蠍":"蝎","蠐":"蛴","蠑":"蝾","蠔":"蚝","蠙":"𧏖","蠟":"蜡","蠣":"蛎","蠦":"𫊮","蠨":"蟏","蠱":"蛊","蠶":"蚕","蠻":"蛮","蠾":"𧑏","衆":"众","衊":"蔑","術":"术","衕":"同","衚":"胡","衛":"卫","衝":"冲","袞":"衮","裊":"袅","裏":"里","補":"补","裝":"装","裡":"里","製":"制","複":"复","褌":"裈","褘":"袆","褲":"裤","褳":"裢","褸":"褛","褻":"亵","襀":"𫌀","襇":"裥","襉":"裥","襏":"袯","襓":"𫋹","襖":"袄","襗":"𫋷","襘":"𫋻","襝":"裣","襠":"裆","襤":"褴","襪":"袜","襬":"摆","襯":"衬","襰":"𧝝","襲":"袭","襴":"襕","襵":"𫌇","覈":"核","見":"见","覎":"觃","規":"规","覓":"觅","視":"视","覘":"觇","覛":"𫌪","覡":"觋","覥":"觍","覦":"觎","親":"亲","覬":"觊","覯":"觏","覲":"觐","覷":"觑","覹":"𫌭","覺":"觉","覼":"𫌨","覽":"览","覿":"觌","觀":"观","觴":"觞","觶":"觯","觸":"触","訁":"讠","訂":"订","訃":"讣","計":"计","訊":"讯","訌":"讧","討":"讨","訏":"𬣙","訐":"讦","訑":"𫍙","訒":"讱","訓":"训","訕":"讪","訖":"讫","託":"托","記":"记","訛":"讹","訜":"𫍛","訝":"讶","訞":"𫍚","訟":"讼","訢":"䜣","訣":"诀","訥":"讷","訨":"𫟞","訩":"讻","訪":"访","設":"设","許":"许","訴":"诉","訶":"诃","診":"诊","註":"注","証":"证","詀":"𧮪","詁":"诂","詆":"诋","詊":"𫟟","詎":"讵","詐":"诈","詑":"𫍡","詒":"诒","詓":"𫍜","詔":"诏","評":"评","詖":"诐","詗":"诇","詘":"诎","詛":"诅","詝":"𬣞","詞":"词","詠":"咏","詡":"诩","詢":"询","詣":"诣","試":"试","詩":"诗","詪":"𬣳","詫":"诧","詬":"诟","詭":"诡","詮":"诠","詰":"诘","話":"话","該":"该","詳":"详","詵":"诜","詷":"𫍣","詼":"诙","詿":"诖","誂":"𫍥","誄":"诔","誅":"诛","誆":"诓","誇":"夸","誋":"𫍪","誌":"志","認":"认","誑":"诳","誒":"诶","誕":"诞","誘":"诱","誚":"诮","語":"语","誠":"诚","誡":"诫","誣":"诬","誤":"误","誥":"诰","誦":"诵","誨":"诲","說":"说","誫":"𫍨","説":"说","誰":"谁","課":"课","誳":"𫍮","誴":"𫟡","誶":"谇","誷":"𫍬","誹":"诽","誺":"𫍧","誼":"谊","誾":"訚","調":"调","諂":"谄","諄":"谆","談":"谈","諉":"诿","請":"请","諍":"诤","諏":"诹","諑":"诼","諒":"谅","諓":"𬣡","論":"论","諗":"谂","諛":"谀","諜":"谍","諝":"谞","諞":"谝","諟":"𬤊","諡":"谥","諢":"诨","諣":"𫍩","諤":"谔","諥":"𫍳","諦":"谛","諧":"谐","諫":"谏","諭":"谕","諮":"咨","諯":"𫍱","諰":"𫍰","諱":"讳","諲":"𬤇","諳":"谙","諴":"𫍯","諶":"谌","諷":"讽","諸":"诸","諺":"谚","諼":"谖","諾":"诺","謀":"谋","謁":"谒","謂":"谓","謄":"誊","謅":"诌","謆":"𫍸","謉":"𫍷","謊":"谎","謎":"谜","謏":"𫍲","謐":"谧","謔":"谑","謖":"谡","謗":"谤","謙":"谦","謚":"谥","講":"讲","謝":"谢","謠":"谣","謡":"谣","謨":"谟","謫":"谪","謬":"谬","謭":"谫","謯":"𫍹","謱":"𫍴","謳":"讴","謸":"𫍵","謹":"谨","謾":"谩","譁":"哗","譂":"𫟠","譅":"𰶎","譆":"𫍻","證":"证","譊":"𫍢","譎":"谲","譏":"讥","譑":"𫍤","譓":"𬤝","譖":"谮","識":"识","譙":"谯","譚":"谭","譜":"谱","譞":"𫍽","譟":"噪","譨":"𫍦","譫":"谵","譭":"毁","譯":"译","議":"议","譴":"谴","護":"护","譸":"诪","譽":"誉","譾":"谫","讀":"读","讅":"谉","變":"变","讋":"詟","讌":"䜩","讎":"雠","讒":"谗","讓":"让","讕":"谰","讖":"谶","讚":"赞","讜":"谠","讞":"谳","豈":"岂","豎":"竖","豐":"丰","豔":"艳","豬":"猪","豵":"𫎆","豶":"豮","貓":"猫","貗":"𫎌","貙":"䝙","貝":"贝","貞":"贞","貟":"贠","負":"负","財":"财","貢":"贡","貧":"贫","貨":"货","販":"贩","貪":"贪","貫":"贯","責":"责","貯":"贮","貰":"贳","貲":"赀","貳":"贰","貴":"贵","貶":"贬","買":"买","貸":"贷","貺":"贶","費":"费","貼":"贴","貽":"贻","貿":"贸","賀":"贺","賁":"贲","賂":"赂","賃":"赁","賄":"贿","賅":"赅","資":"资","賈":"贾","賊":"贼","賑":"赈","賒":"赊","賓":"宾","賕":"赇","賙":"赒","賚":"赉","賜":"赐","賝":"𫎩","賞":"赏","賟":"𧹖","賠":"赔","賡":"赓","賢":"贤","賣":"卖","賤":"贱","賦":"赋","賧":"赕","質":"质","賫":"赍","賬":"账","賭":"赌","賰":"䞐","賴":"赖","賵":"赗","賺":"赚","賻":"赙","購":"购","賽":"赛","賾":"赜","贃":"𧹗","贄":"贽","贅":"赘","贇":"赟","贈":"赠","贉":"𫎫","贊":"赞","贋":"赝","贍":"赡","贏":"赢","贐":"赆","贑":"𫎬","贓":"赃","贔":"赑","贖":"赎","贗":"赝","贚":"𫎦","贛":"赣","贜":"赃","赬":"赪","趕":"赶","趙":"赵","趨":"趋","趲":"趱","跡":"迹","踐":"践","踰":"逾","踴":"踊","蹌":"跄","蹔":"𫏐","蹕":"跸","蹟":"迹","蹠":"跖","蹣":"蹒","蹤":"踪","蹳":"𫏆","蹺":"跷","蹻":"𫏋","躂":"跶","躉":"趸","躊":"踌","躋":"跻","躍":"跃","躎":"䟢","躑":"踯","躒":"跞","躓":"踬","躕":"蹰","躘":"𨀁","躚":"跹","躝":"𨅬","躡":"蹑","躥":"蹿","躦":"躜","躪":"躏","軀":"躯","軉":"𨉗","車":"车","軋":"轧","軌":"轨","軍":"军","軏":"𫐄","軑":"轪","軒":"轩","軔":"轫","軕":"𫐅","軗":"𨐅","軛":"轭","軜":"𫐇","軝":"𬨂","軟":"软","軤":"轷","軨":"𫐉","軫":"轸","軬":"𫐊","軲":"轱","軷":"𫐈","軸":"轴","軹":"轵","軺":"轺","軻":"轲","軼":"轶","軾":"轼","軿":"𫐌","較":"较","輄":"𨐈","輅":"辂","輇":"辁","輈":"辀","載":"载","輊":"轾","輋":"𪨶","輒":"辄","輓":"挽","輔":"辅","輕":"轻","輖":"𫐏","輗":"𫐐","輛":"辆","輜":"辎","輝":"辉","輞":"辋","輟":"辍","輢":"𫐎","輥":"辊","輦":"辇","輨":"𫐑","輩":"辈","輪":"轮","輬":"辌","輮":"𫐓","輯":"辑","輳":"辏","輶":"𬨎","輷":"𫐒","輸":"输","輻":"辐","輼":"辒","輾":"辗","輿":"舆","轀":"辒","轂":"毂","轄":"辖","轅":"辕","轆":"辘","轇":"𫐖","轉":"转","轊":"𫐕","轍":"辙","轎":"轿","轐":"𫐗","轔":"辚","轗":"𫐘","轟":"轰","轠":"𫐙","轡":"辔","轢":"轹","轣":"𫐆","轤":"轳","辦":"办","辭":"辞","辮":"辫","辯":"辩","農":"农","迴":"回","逕":"迳","這":"这","連":"连","週":"周","進":"进","遊":"游","運":"运","過":"过","達":"达","違":"违","遙":"遥","遜":"逊","遞":"递","遠":"远","遡":"溯","適":"适","遱":"𫐷","遲":"迟","遷":"迁","選":"选","遺":"遗","遼":"辽","邁":"迈","還":"还","邇":"迩","邊":"边","邏":"逻","邐":"逦","郟":"郏","郵":"邮","鄆":"郓","鄉":"乡","鄒":"邹","鄔":"邬","鄖":"郧","鄟":"𫑘","鄧":"邓","鄩":"𬩽","鄭":"郑","鄰":"邻","鄲":"郸","鄳":"𫑡","鄴":"邺","鄶":"郐","鄺":"邝","酇":"酂","酈":"郦","醃":"腌","醖":"酝","醜":"丑","醞":"酝","醟":"蒏","醣":"糖","醫":"医","醬":"酱","醱":"酦","醲":"𬪩","醶":"𫑷","釀":"酿","釁":"衅","釃":"酾","釅":"酽","釋":"释","釐":"厘","釒":"钅","釓":"钆","釔":"钇","釕":"钌","釗":"钊","釘":"钉","釙":"钋","釚":"𫟲","針":"针","釟":"𫓥","釣":"钓","釤":"钐","釦":"扣","釧":"钏","釨":"𫓦","釩":"钒","釲":"𫟳","釳":"𨰿","釴":"𬬩","釵":"钗","釷":"钍","釹":"钕","釺":"钎","釾":"䥺","釿":"𬬱","鈀":"钯","鈁":"钫","鈃":"钘","鈄":"钭","鈅":"钥","鈆":"𫓪","鈇":"𫓧","鈈":"钚","鈉":"钠","鈋":"𨱂","鈍":"钝","鈎":"钩","鈐":"钤","鈑":"钣","鈒":"钑","鈔":"钞","鈕":"钮","鈖":"𫟴","鈗":"𫟵","鈛":"𫓨","鈞":"钧","鈠":"𨱁","鈡":"钟","鈣":"钙","鈥":"钬","鈦":"钛","鈧":"钪","鈮":"铌","鈯":"𨱄","鈰":"铈","鈲":"𨱃","鈳":"钶","鈴":"铃","鈷":"钴","鈸":"钹","鈹":"铍","鈺":"钰","鈽":"钸","鈾":"铀","鈿":"钿","鉀":"钾","鉁":"𨱅","鉅":"巨","鉆":"钻","鉈":"铊","鉉":"铉","鉊":"𬬿","鉋":"铇","鉍":"铋","鉑":"铂","鉔":"𫓬","鉕":"钷","鉗":"钳","鉚":"铆","鉛":"铅","鉝":"𫟷","鉞":"钺","鉠":"𫓭","鉢":"钵","鉤":"钩","鉥":"𬬸","鉦":"钲","鉧":"𬭁","鉬":"钼","鉭":"钽","鉮":"𬬹","鉳":"锫","鉶":"铏","鉷":"𫟹","鉸":"铰","鉺":"铒","鉻":"铬","鉽":"𫟸","鉾":"𫓴","鉿":"铪","銀":"银","銁":"𫓲","銂":"𫟻","銃":"铳","銅":"铜","銈":"𫓯","銊":"𫓰","銍":"铚","銏":"𫟶","銑":"铣","銓":"铨","銖":"铢","銘":"铭","銚":"铫","銛":"铦","銜":"衔","銠":"铑","銣":"铷","銥":"铱","銦":"铟","銨":"铵","銩":"铥","銪":"铕","銫":"铯","銬":"铐","銱":"铞","銳":"锐","銶":"𨱇","銷":"销","銹":"锈","銻":"锑","銼":"锉","鋁":"铝","鋂":"𰾄","鋃":"锒","鋅":"锌","鋇":"钡","鋉":"𨱈","鋌":"铤","鋏":"铗","鋐":"𬭎","鋒":"锋","鋗":"𫓶","鋙":"铻","鋝":"锊","鋟":"锓","鋠":"𫓵","鋣":"铘","鋤":"锄","鋥":"锃","鋦":"锔","鋨":"锇","鋩":"铓","鋪":"铺","鋭":"锐","鋮":"铖","鋯":"锆","鋰":"锂","鋱":"铽","鋶":"锍","鋸":"锯","鋹":"𬬮","鋼":"钢","錀":"𬬭","錁":"锞","錂":"𨱋","錄":"录","錆":"锖","錇":"锫","錈":"锩","錏":"铔","錐":"锥","錒":"锕","錕":"锟","錘":"锤","錙":"锱","錚":"铮","錛":"锛","錜":"𫓻","錝":"𫓽","錞":"𬭚","錟":"锬","錠":"锭","錡":"锜","錢":"钱","錤":"𫓹","錥":"𫓾","錦":"锦","錨":"锚","錩":"锠","錫":"锡","錮":"锢","錯":"错","録":"录","錳":"锰","錶":"表","錸":"铼","錼":"镎","錽":"𫓸","鍀":"锝","鍁":"锨","鍃":"锪","鍄":"𨱉","鍅":"钫","鍆":"钔","鍇":"锴","鍈":"锳","鍉":"𫔂","鍊":"炼","鍋":"锅","鍍":"镀","鍒":"𫔄","鍔":"锷","鍘":"铡","鍚":"钖","鍛":"锻","鍠":"锽","鍤":"锸","鍥":"锲","鍩":"锘","鍬":"锹","鍭":"𬭤","鍮":"𨱎","鍰":"锾","鍵":"键","鍶":"锶","鍺":"锗","鍼":"针","鍾":"钟","鎂":"镁","鎄":"锿","鎇":"镅","鎈":"𫟿","鎊":"镑","鎌":"镰","鎍":"𫔅","鎓":"𬭩","鎔":"镕","鎖":"锁","鎘":"镉","鎙":"𫔈","鎚":"锤","鎛":"镈","鎝":"𨱏","鎞":"𫔇","鎡":"镃","鎢":"钨","鎣":"蓥","鎦":"镏","鎧":"铠","鎩":"铩","鎪":"锼","鎬":"镐","鎭":"镇","鎮":"镇","鎯":"𨱍","鎰":"镒","鎲":"镋","鎳":"镍","鎵":"镓","鎶":"鿔","鎷":"𨰾","鎸":"镌","鎿":"镎","鏃":"镞","鏆":"𨱌","鏇":"旋","鏈":"链","鏉":"𨱒","鏌":"镆","鏍":"镙","鏏":"𬭬","鏐":"镠","鏑":"镝","鏗":"铿","鏘":"锵","鏚":"𬭭","鏜":"镗","鏝":"镘","鏞":"镛","鏟":"铲","鏡":"镜","鏢":"镖","鏤":"镂","鏥":"𫔊","鏦":"𫓩","鏨":"錾","鏰":"镚","鏵":"铧","鏷":"镤","鏹":"镪","鏺":"䥽","鏻":"𬭸","鏽":"锈","鏾":"𫔌","鐃":"铙","鐄":"𨱑","鐇":"𫔍","鐈":"𫓱","鐋":"铴","鐍":"𫔎","鐎":"𨱓","鐏":"𨱔","鐐":"镣","鐒":"铹","鐓":"镦","鐔":"镡","鐘":"钟","鐙":"镫","鐝":"镢","鐠":"镨","鐥":"䦅","鐦":"锎","鐧":"锏","鐨":"镄","鐩":"𬭼","鐪":"𫓺","鐫":"镌","鐮":"镰","鐯":"䦃","鐲":"镯","鐳":"镭","鐵":"铁","鐶":"镮","鐸":"铎","鐺":"铛","鐼":"𫔁","鐽":"𫟼","鐿":"镱","鑀":"𰾭","鑄":"铸","鑉":"𫠁","鑊":"镬","鑌":"镔","鑑":"鉴","鑒":"鉴","鑔":"镲","鑕":"锧","鑞":"镴","鑠":"铄","鑣":"镳","鑥":"镥","鑪":"𬬻","鑭":"镧","鑰":"钥","鑱":"镵","鑲":"镶","鑴":"𫔔","鑷":"镊","鑹":"镩","鑼":"锣","鑽":"钻","鑾":"銮","鑿":"凿","钁":"镢","钂":"镋","長":"长","門":"门","閂":"闩","閃":"闪","閆":"闫","閈":"闬","閉":"闭","開":"开","閌":"闶","閍":"𨸂","閎":"闳","閏":"闰","閐":"𨸃","閑":"闲","閒":"闲","間":"间","閔":"闵","閗":"𫔯","閘":"闸","閝":"𫠂","閞":"𫔰","閡":"阂","閣":"阁","閤":"合","閥":"阀","閨":"闺","閩":"闽","閫":"阃","閬":"阆","閭":"闾","閱":"阅","閲":"阅","閵":"𫔴","閶":"阊","閹":"阉","閻":"阎","閼":"阏","閽":"阍","閾":"阈","閿":"阌","闃":"阒","闆":"板","闇":"暗","闈":"闱","闉":"𬮱","闊":"阔","闋":"阕","闌":"阑","闍":"阇","闐":"阗","闑":"𫔶","闒":"阘","闓":"闿","闔":"阖","闕":"阙","闖":"闯","關":"关","闞":"阚","闠":"阓","闡":"阐","闢":"辟","闤":"阛","闥":"闼","陘":"陉","陝":"陕","陞":"升","陣":"阵","陰":"阴","陳":"陈","陸":"陆","陽":"阳","隉":"陧","隊":"队","階":"阶","隑":"𬮿","隕":"陨","際":"际","隤":"𬯎","隨":"随","險":"险","隮":"𬯀","隯":"陦","隱":"隐","隴":"陇","隸":"隶","隻":"只","雋":"隽","雖":"虽","雙":"双","雛":"雏","雜":"杂","雞":"鸡","離":"离","難":"难","雲":"云","電":"电","霑":"沾","霢":"霡","霣":"𫕥","霧":"雾","霼":"𪵣","霽":"霁","靂":"雳","靄":"霭","靆":"叇","靈":"灵","靉":"叆","靚":"靓","靜":"静","靝":"靔","靦":"腼","靧":"𫖃","靨":"靥","鞏":"巩","鞝":"绱","鞦":"秋","鞽":"鞒","鞾":"𫖇","韁":"缰","韃":"鞑","韆":"千","韉":"鞯","韋":"韦","韌":"韧","韍":"韨","韓":"韩","韙":"韪","韚":"𫠅","韛":"𫖔","韜":"韬","韝":"鞲","韞":"韫","韠":"𫖒","韻":"韵","響":"响","頁":"页","頂":"顶","頃":"顷","項":"项","順":"顺","頇":"顸","須":"须","頊":"顼","頌":"颂","頍":"𫠆","頎":"颀","頏":"颃","預":"预","頑":"顽","頒":"颁","頓":"顿","頔":"𬱖","頗":"颇","領":"领","頜":"颌","頠":"𬱟","頡":"颉","頤":"颐","頦":"颏","頫":"𫖯","頭":"头","頮":"颒","頰":"颊","頲":"颋","頴":"颕","頵":"𫖳","頷":"颔","頸":"颈","頹":"颓","頻":"频","頽":"颓","顂":"𩓋","顃":"𩖖","顅":"𫖶","顆":"颗","題":"题","額":"额","顎":"颚","顏":"颜","顒":"颙","顓":"颛","顔":"颜","顗":"𫖮","願":"愿","顙":"颡","顛":"颠","類":"类","顢":"颟","顣":"𫖹","顥":"颢","顧":"顾","顫":"颤","顬":"颥","顯":"显","顰":"颦","顱":"颅","顳":"颞","顴":"颧","風":"风","颭":"飐","颮":"飑","颯":"飒","颰":"𩙥","颱":"台","颳":"刮","颶":"飓","颷":"𩙪","颸":"飔","颺":"飏","颻":"飖","颼":"飕","颾":"𩙫","飀":"飗","飄":"飘","飆":"飙","飈":"飚","飋":"𫗋","飛":"飞","飠":"饣","飢":"饥","飣":"饤","飥":"饦","飦":"𫗞","飩":"饨","飪":"饪","飫":"饫","飭":"饬","飯":"饭","飱":"飧","飲":"饮","飴":"饴","飵":"𫗢","飶":"𫗣","飼":"饲","飽":"饱","飾":"饰","飿":"饳","餃":"饺","餄":"饸","餅":"饼","餈":"糍","餉":"饷","養":"养","餌":"饵","餎":"饹","餏":"饻","餑":"饽","餒":"馁","餓":"饿","餔":"𫗦","餕":"馂","餖":"饾","餗":"𫗧","餘":"余","餚":"肴","餛":"馄","餜":"馃","餞":"饯","餡":"馅","餦":"𫗠","餧":"𫗪","館":"馆","餪":"𫗬","餫":"𫗥","餬":"糊","餭":"𫗮","餱":"糇","餳":"饧","餵":"喂","餶":"馉","餷":"馇","餸":"𩠌","餺":"馎","餼":"饩","餾":"馏","餿":"馊","饁":"馌","饃":"馍","饅":"馒","饈":"馐","饉":"馑","饊":"馓","饋":"馈","饌":"馔","饑":"饥","饒":"饶","饗":"飨","饘":"𫗴","饜":"餍","饞":"馋","饟":"𫗵","饠":"𫗩","饢":"馕","馬":"马","馭":"驭","馮":"冯","馯":"𫘛","馱":"驮","馳":"驰","馴":"驯","馹":"驲","馼":"𫘜","駁":"驳","駃":"𫘝","駉":"𬳶","駊":"𫘟","駎":"𩧨","駐":"驻","駑":"驽","駒":"驹","駓":"𬳵","駔":"驵","駕":"驾","駘":"骀","駙":"驸","駚":"𩧫","駛":"驶","駝":"驼","駞":"𫘞","駟":"驷","駡":"骂","駢":"骈","駤":"𫘠","駧":"𩧲","駩":"𩧴","駪":"𬳽","駫":"𫘡","駭":"骇","駰":"骃","駱":"骆","駶":"𩧺","駸":"骎","駻":"𫘣","駼":"𬳿","駿":"骏","騁":"骋","騂":"骍","騃":"𫘤","騄":"𫘧","騅":"骓","騉":"𫘥","騊":"𫘦","騌":"骔","騍":"骒","騎":"骑","騏":"骐","騑":"𬴂","騔":"𩨀","騖":"骛","騙":"骗","騚":"𩨊","騜":"𫘩","騝":"𩨃","騞":"𬴃","騟":"𩨈","騠":"𫘨","騤":"骙","騧":"䯄","騪":"𩨄","騫":"骞","騭":"骘","騮":"骝","騰":"腾","騱":"𫘬","騴":"𫘫","騵":"𫘪","騶":"驺","騷":"骚","騸":"骟","騻":"𫘭","騼":"𫠋","騾":"骡","驀":"蓦","驁":"骜","驂":"骖","驃":"骠","驄":"骢","驅":"驱","驊":"骅","驋":"𩧯","驌":"骕","驍":"骁","驎":"𬴊","驏":"骣","驓":"𫘯","驕":"骄","驗":"验","驙":"𫘰","驚":"惊","驛":"驿","驟":"骤","驢":"驴","驤":"骧","驥":"骥","驦":"骦","驨":"𫘱","驪":"骊","驫":"骉","骯":"肮","髏":"髅","髒":"脏","體":"体","髕":"髌","髖":"髋","髮":"发","鬆":"松","鬍":"胡","鬖":"𩭹","鬚":"须","鬠":"𫘽","鬢":"鬓","鬥":"斗","鬧":"闹","鬨":"哄","鬩":"阋","鬮":"阄","鬱":"郁","鬹":"鬶","魎":"魉","魘":"魇","魚":"鱼","魛":"鱽","魟":"𫚉","魢":"鱾","魥":"𩽹","魦":"𫚌","魨":"鲀","魯":"鲁","魴":"鲂","魵":"𫚍","魷":"鱿","魺":"鲄","魽":"𫠐","鮀":"𬶍","鮁":"鲅","鮃":"鲆","鮄":"𫚒","鮅":"𫚑","鮆":"𫚖","鮈":"𬶋","鮊":"鲌","鮋":"鲉","鮍":"鲏","鮎":"鲇","鮐":"鲐","鮑":"鲍","鮒":"鲋","鮓":"鲊","鮚":"鲒","鮜":"鲘","鮝":"鲞","鮞":"鲕","鮟":"𩽾","鮠":"𬶏","鮡":"𬶐","鮣":"䲟","鮤":"𫚓","鮦":"鲖","鮪":"鲔","鮫":"鲛","鮭":"鲑","鮮":"鲜","鮯":"𫚗","鮰":"𫚔","鮳":"鲓","鮵":"𫚛","鮶":"鲪","鮸":"𩾃","鮺":"鲝","鮿":"𫚚","鯀":"鲧","鯁":"鲠","鯄":"𩾁","鯆":"𫚙","鯇":"鲩","鯉":"鲤","鯊":"鲨","鯒":"鲬","鯔":"鲻","鯕":"鲯","鯖":"鲭","鯗":"鲞","鯛":"鲷","鯝":"鲴","鯞":"𫚡","鯡":"鲱","鯢":"鲵","鯤":"鲲","鯧":"鲳","鯨":"鲸","鯪":"鲮","鯫":"鲰","鯬":"𫚞","鯰":"鲶","鯱":"𩾇","鯴":"鲺","鯶":"𩽼","鯷":"鳀","鯻":"𬶟","鯽":"鲫","鯾":"𫚣","鯿":"鳊","鰁":"鳈","鰂":"鲗","鰃":"鳂","鰆":"䲠","鰈":"鲽","鰉":"鳇","鰊":"𬶠","鰋":"𫚢","鰌":"䲡","鰍":"鳅","鰏":"鲾","鰐":"鳄","鰑":"𫚊","鰒":"鳆","鰓":"鳃","鰕":"𫚥","鰛":"鳁","鰜":"鳒","鰟":"鳑","鰠":"鳋","鰣":"鲥","鰤":"𫚕","鰥":"鳏","鰦":"𫚤","鰧":"䲢","鰨":"鳎","鰩":"鳐","鰫":"𫚦","鰭":"鳍","鰮":"鳁","鰱":"鲢","鰲":"鳌","鰳":"鳓","鰵":"鳘","鰶":"𬶭","鰷":"鲦","鰹":"鲣","鰺":"鲹","鰻":"鳗","鰼":"鳛","鰽":"𫚧","鰾":"鳔","鱀":"𬶨","鱂":"鳉","鱄":"𫚋","鱅":"鳙","鱆":"𫠒","鱇":"𩾌","鱈":"鳕","鱉":"鳖","鱊":"𫚪","鱒":"鳟","鱔":"鳝","鱖":"鳜","鱗":"鳞","鱘":"鲟","鱚":"𬶮","鱝":"鲼","鱟":"鲎","鱠":"鲙","鱢":"𫚫","鱣":"鳣","鱤":"鳡","鱧":"鳢","鱨":"鲿","鱭":"鲚","鱮":"𫚈","鱯":"鳠","鱲":"𫚭","鱷":"鳄","鱸":"鲈","鱺":"鲡","鳥":"鸟","鳧":"凫","鳩":"鸠","鳬":"凫","鳲":"鸤","鳳":"凤","鳴":"鸣","鳶":"鸢","鳷":"𫛛","鳼":"𪉃","鳽":"𫛚","鳾":"䴓","鴀":"𫛜","鴃":"𫛞","鴅":"𫛝","鴆":"鸩","鴇":"鸨","鴉":"鸦","鴐":"𫛤","鴒":"鸰","鴔":"𫛡","鴕":"鸵","鴗":"𫁡","鴛":"鸳","鴜":"𪉈","鴝":"鸲","鴞":"鸮","鴟":"鸱","鴣":"鸪","鴥":"𫛣","鴦":"鸯","鴨":"鸭","鴮":"𫛦","鴯":"鸸","鴰":"鸹","鴲":"𪉆","鴳":"𫛩","鴴":"鸻","鴷":"䴕","鴻":"鸿","鴽":"𫛪","鴿":"鸽","鵁":"䴔","鵂":"鸺","鵃":"鸼","鵊":"𫛥","鵏":"𬷕","鵐":"鹀","鵑":"鹃","鵒":"鹆","鵓":"鹁","鵚":"𪉍","鵜":"鹈","鵝":"鹅","鵟":"𫛭","鵠":"鹄","鵡":"鹉","鵧":"𫛨","鵩":"𫛳","鵪":"鹌","鵫":"𫛱","鵬":"鹏","鵮":"鹐","鵯":"鹎","鵰":"雕","鵲":"鹊","鵷":"鹓","鵾":"鹍","鶄":"䴖","鶇":"鸫","鶉":"鹑","鶊":"鹒","鶌":"𫛵","鶒":"𫛶","鶓":"鹋","鶖":"鹙","鶗":"𫛸","鶘":"鹕","鶚":"鹗","鶠":"𬸘","鶡":"鹖","鶥":"鹛","鶦":"𫛷","鶩":"鹜","鶪":"䴗","鶬":"鸧","鶭":"𫛯","鶯":"莺","鶰":"𫛫","鶱":"𬸣","鶲":"鹟","鶴":"鹤","鶹":"鹠","鶺":"鹡","鶻":"鹘","鶼":"鹣","鶿":"鹚","鷀":"鹚","鷁":"鹢","鷂":"鹞","鷄":"鸡","鷅":"𫛽","鷉":"䴘","鷊":"鹝","鷐":"𫜀","鷓":"鹧","鷔":"𪉑","鷖":"鹥","鷗":"鸥","鷙":"鸷","鷚":"鹨","鷟":"𬸦","鷣":"𫜃","鷤":"𫛴","鷥":"鸶","鷦":"鹪","鷨":"𪉊","鷩":"𫜁","鷫":"鹔","鷭":"𬸪","鷯":"鹩","鷲":"鹫","鷳":"鹇","鷴":"鹇","鷷":"𫜄","鷸":"鹬","鷹":"鹰","鷺":"鹭","鷽":"鸴","鷿":"𬸯","鸂":"㶉","鸇":"鹯","鸊":"䴙","鸋":"𫛢","鸌":"鹱","鸏":"鹲","鸑":"𬸚","鸕":"鸬","鸗":"𫛟","鸘":"鹴","鸚":"鹦","鸛":"鹳","鸝":"鹂","鸞":"鸾","鹵":"卤","鹹":"咸","鹺":"鹾","鹼":"碱","鹽":"盐","麗":"丽","麥":"麦","麨":"𪎊","麩":"麸","麪":"面","麫":"面","麬":"𤿲","麯":"曲","麲":"𪎉","麳":"𪎌","麴":"曲","麵":"面","麷":"𫜑","麼":"么","麽":"么","黃":"黄","黌":"黉","點":"点","黨":"党","黲":"黪","黴":"霉","黶":"黡","黷":"黩","黽":"黾","黿":"鼋","鼂":"鼌","鼉":"鼍","鼕":"冬","鼴":"鼹","齊":"齐","齋":"斋","齎":"赍","齏":"齑","齒":"齿","齔":"龀","齕":"龁","齗":"龂","齘":"𬹼","齙":"龅","齜":"龇","齟":"龃","齠":"龆","齡":"龄","齣":"出","齦":"龈","齧":"啮","齩":"𫜪","齪":"龊","齬":"龉","齭":"𫜭","齮":"𬺈","齯":"𫠜","齰":"𫜬","齲":"龋","齴":"𫜮","齶":"腭","齷":"龌","齼":"𬺓","齾":"𫜰","龍":"龙","龎":"厐","龐":"庞","龑":"䶮","龓":"𫜲","龔":"龚","龕":"龛","龜":"龟","龭":"𩨎","龯":"𨱆","鿁":"䜤","鿓":"鿒","𠁞":"𠀾","𠌥":"𠆿","𠏢":"𠉗","𠐊":"𫝋","𠗣":"㓆","𠞆":"𠛆","𠠎":"𠚳","𠬙":"𪠡","𠽃":"𪠺","𠿕":"𪜎","𡂡":"𪢒","𡃄":"𪡺","𡃕":"𠴛","𡃤":"𪢐","𡄔":"𠴢","𡄣":"𠵸","𡅏":"𠲥","𡅯":"𪢖","𡑍":"𫭼","𡑭":"𡋗","𡓁":"𪤄","𡓾":"𡋀","𡔖":"𡍣","𡞵":"㛟","𡟫":"𫝪","𡠹":"㛿","𡢃":"㛠","𡮉":"𡭜","𡮣":"𡭬","𡳳":"𡳃","𡸗":"𪨩","𡹬":"𪨹","𡻕":"岁","𡽗":"𡸃","𡾱":"㟜","𡿖":"𪩛","𢍰":"𪪴","𢠼":"𢙑","𢣐":"𪬚","𢣚":"𢘝","𢣭":"𢘞","𢤩":"𪫡","𢤱":"𢘙","𢤿":"𪬯","𢯷":"𪭝","𢶒":"𪭯","𢶫":"𢫞","𢷮":"𢫊","𢹿":"𢬦","𢺳":"𪮳","𣈶":"暅","𣋋":"𣈣","𣍐":"𫧃","𣙎":"㭣","𣜬":"𪳗","𣝕":"𣘷","𣞻":"𣘓","𣠩":"𣞎","𣠲":"𣑶","𣯩":"𣯣","𣯴":"𣭤","𣯶":"毶","𣽏":"𪶮","𣾷":"㳢","𣿉":"𣶫","𤁣":"𣺽","𤄷":"𪶒","𤅶":"𣷷","𤑳":"𤎻","𤑹":"𪹀","𤒎":"𤊀","𤒻":"𪹹","𤓌":"𪹠","𤓎":"𤎺","𤓩":"𤊰","𤘀":"𪺣","𤛮":"𤙯","𤛱":"𫞢","𤜆":"𪺪","𤠮":"𪺸","𤢟":"𤝢","𤢻":"𢢐","𤩂":"𫞧","𤪺":"㻘","𤫩":"㻏","𤬅":"𪼴","𤳷":"𪽝","𤳸":"𤳄","𤷃":"𪽭","𤸫":"𤶧","𤺔":"𪽴","𥊝":"𥅿","𥌃":"𥅘","𥏝":"𪿊","𥕥":"𥐰","𥖅":"𥐯","𥖲":"𪿞","𥗇":"𪿵","𥗽":"𬒗","𥜐":"𫀓","𥜰":"𫀌","𥞵":"𥞦","𥢢":"䅪","𥢶":"𫞷","𥢷":"𫀮","𥨐":"𥧂","𥪂":"𥩺","𥯤":"𫁳","𥴨":"𫂖","𥴼":"𫁺","𥵃":"𥱔","𥵊":"𥭉","𥶽":"𫁱","𥸠":"𥮋","𥻦":"𫂿","𥼽":"𥹥","𥽖":"𥺇","𥾯":"𫄝","𥿊":"𦈈","𦀖":"𫄦","𦂅":"𦈒","𦃄":"𦈗","𦃩":"𫄯","𦅇":"𫄪","𦅈":"𫄵","𦆲":"𫟇","𦒀":"𫅥","𦔖":"𫅼","𦘧":"𡳒","𦟼":"𫆝","𦠅":"𫞅","𦡝":"𫆫","𦢈":"𣍨","𦣎":"𦟗","𦧺":"𫇘","𦪙":"䑽","𦪽":"𦨩","𦱌":"𫇪","𦾟":"𦶻","𧎈":"𧌥","𧒯":"𫊹","𧔥":"𧒭","𧕟":"𧉐","𧜗":"䘞","𧜵":"䙊","𧝞":"䘛","𧞫":"𫌋","𧟀":"𧝧","𧡴":"𫌫","𧢄":"𫌬","𧦝":"𫍞","𧦧":"𫍟","𧩕":"𫍭","𧩙":"䜥","𧩼":"𫍶","𧫝":"𫍺","𧬤":"𫍼","𧭈":"𫍾","𧭹":"𫍐","𧳟":"𧳕","𧵳":"䞌","𧶔":"𧹓","𧶧":"䞎","𧷎":"𪠀","𧸘":"𫎨","𧹈":"𪥠","𧽯":"𫎸","𨂐":"𫏌","𨄣":"𨀱","𨅍":"𨁴","𨆪":"𫏕","𨇁":"𧿈","𨇞":"𨅫","𨇤":"𫏨","𨇰":"𫏞","𨇽":"𫏑","𨈊":"𨂺","𨈌":"𨄄","𨊰":"䢀","𨊸":"䢁","𨊻":"𨐆","𨋢":"䢂","𨌈":"𫐍","𨍰":"𫐔","𨎌":"𫐋","𨎮":"𨐉","𨏠":"𨐇","𨏥":"𨐊","𨞺":"𫟫","𨟊":"𫟬","𨢿":"𨡙","𨣈":"𨡺","𨣞":"𨟳","𨣧":"𨠨","𨤻":"𨤰","𨥛":"𨱀","𨥟":"𫓫","𨦫":"䦀","𨧀":"𬭊","𨧜":"䦁","𨧰":"𫟽","𨧱":"𨱊","𨨏":"𬭛","𨨛":"𫓼","𨨢":"𫓿","𨩰":"𫟾","𨪕":"𫓮","𨫒":"𨱐","𨬖":"𫔏","𨭆":"𬭶","𨭎":"𬭳","𨭖":"𫔑","𨭸":"𫔐","𨮂":"𨱕","𨮳":"𫔒","𨯅":"䥿","𨯟":"𫔓","𨰃":"𫔉","𨰋":"𫓳","𨰥":"𫔕","𨰲":"𫔃","𨲳":"𫔖","𨳑":"𨸁","𨳕":"𨸀","𨴗":"𨸅","𨴹":"𫔲","𨵩":"𨸆","𨵸":"𨸇","𨶀":"𨸉","𨶏":"𨸊","𨶮":"𨸌","𨶲":"𨸋","𨷲":"𨸎","𨼳":"𫔽","𨽏":"𨸘","𩀨":"𫕚","𩅙":"𫕨","𩎖":"𫖑","𩎢":"𩏾","𩏂":"𫖓","𩏠":"𫖖","𩏪":"𩏽","𩏷":"𫃗","𩑔":"𫖪","𩒎":"𫖭","𩓣":"𩖕","𩓥":"𫖵","𩔑":"𫖷","𩔳":"𫖴","𩖰":"𫠇","𩗀":"𩙦","𩗓":"𫗈","𩗴":"𫗉","𩘀":"𩙩","𩘝":"𩙭","𩘹":"𩙨","𩘺":"𩙬","𩙈":"𩙰","𩚛":"𩟿","𩚥":"𩠀","𩚩":"𫗡","𩚵":"𩠁","𩛆":"𩠂","𩛌":"𫗤","𩛡":"𫗨","𩛩":"𩠃","𩜇":"𩠉","𩜦":"𩠆","𩜵":"𩠊","𩝔":"𩠋","𩝽":"𫗳","𩞄":"𩠎","𩞦":"𩠏","𩞯":"䭪","𩟐":"𩠅","𩟗":"𫗚","𩠴":"𩠠","𩡣":"𩡖","𩡺":"𩧦","𩢡":"𩧬","𩢴":"𩧵","𩢸":"𩧳","𩢾":"𩧮","𩣏":"𩧶","𩣑":"䯃","𩣫":"𩧸","𩣵":"𩧻","𩣺":"𩧼","𩤊":"𩧩","𩤙":"𩨆","𩤲":"𩨉","𩤸":"𩨅","𩥄":"𩨋","𩥇":"𩨍","𩥉":"𩧱","𩥑":"𩨌","𩦠":"𫠌","𩧆":"𩨐","𩭙":"𩬣","𩯁":"𫙂","𩯳":"𩯒","𩰀":"𩬤","𩰹":"𩰰","𩳤":"𩲒","𩴵":"𩴌","𩵦":"𫠏","𩵩":"𩽺","𩵹":"𩽻","𩶁":"𫚎","𩶘":"䲞","𩶰":"𩽿","𩶱":"𩽽","𩷰":"𩾄","𩸃":"𩾅","𩸄":"𫚝","𩸡":"𫚟","𩸦":"𩾆","𩻗":"𫚨","𩻬":"𫚩","𩻮":"𫚘","𩼶":"𫚬","𩽇":"𩾎","𩿅":"𫠖","𩿤":"𫛠","𩿪":"𪉄","𪀖":"𫛧","𪀦":"𪉅","𪀾":"𪉋","𪁈":"𪉉","𪁖":"𪉌","𪂆":"𪉎","𪃍":"𪉐","𪃏":"𪉏","𪃒":"𫛻","𪃧":"𫛹","𪄆":"𪉔","𪄕":"𪉒","𪅂":"𫜂","𪆷":"𫛾","𪇳":"𪉕","𪈼":"𱊜","𪉸":"𫜊","𪋿":"𫧮","𪌭":"𫜓","𪍠":"𫜕","𪓰":"𫜟","𪔵":"𪔭","𪘀":"𪚏","𪘯":"𪚐","𪙏":"𫜯","𪟖":"𠛾","𪷓":"𣶭","𫒡":"𫓷","𫜦":"𫜫"};
  const ZH_TS_PHRASES = {"一目瞭然":"一目了然","上鍊":"上链","不瞭解":"不了解","么麼":"幺麽","么麽":"幺麽","乾乾淨淨":"干干净净","乾乾脆脆":"干干脆脆","乾圖":"乾图","乾坤一擲":"乾坤一掷","乾斷":"乾断","乾清宮":"乾清宫","乾紅":"乾红","乾綱":"乾纲","乾縣":"乾县","乾隆年間":"乾隆年间","二噁英":"二𫫇英","以免藉口":"以免借口","以功覆過":"以功复过","侔德覆載":"侔德复载","傢俱":"家具","傷亡枕藉":"伤亡枕藉","凌藉":"凌借","出醜狼藉":"出丑狼藉","函覆":"函复","千鍾粟":"千锺粟","反反覆覆":"反反复复","反覆":"反复","反覆思維":"反复思维","反覆思量":"反复思量","反覆性":"反复性","名覆金甌":"名复金瓯","回覆":"回复","壺裏乾坤":"壶里乾坤","大目乾連冥間救母變文":"大目乾连冥间救母变文","射覆":"射复","幺麼":"幺麽","幺麼小丑":"幺麽小丑","幺麼小醜":"幺麽小丑","張法乾":"张法乾","彷彿":"仿佛","徵絃":"徵弦","徵聲":"徵声","徵調":"徵调","情有獨鍾":"情有独钟","憑藉":"凭借","憑藉着":"凭借着","手鍊":"手链","扭轉乾坤":"扭转乾坤","找藉口":"找借口","拉鍊":"拉链","拉鍊工程":"拉链工程","拜覆":"拜复","據瞭解":"据了解","文錦覆阱":"文锦复阱","於倫":"於伦","於則":"於则","於單":"於单","於戲":"於戏","於梨華":"於梨华","於潛":"於潜","旋乾轉坤":"旋乾转坤","旋轉乾坤":"旋转乾坤","旋轉乾坤之力":"旋转乾坤之力","明瞭":"明了","明覆":"明复","書中自有千鍾粟":"书中自有千锺粟","李澤鉅":"李泽钜","李鍊福":"李链福","李鍾郁":"李锺郁","沈沒":"沉没","沈沒成本":"沉没成本","沈積":"沉积","沈船":"沉船","沈默":"沉默","浪蕩乾坤":"浪荡乾坤","滑藉":"滑借","無序":"无序","牴牾":"抵牾","牴觸":"抵触","狐藉虎威":"狐借虎威","珍珠項鍊":"珍珠项链","甚鉅":"甚钜","申覆":"申复","畢昇":"毕昇","發覆":"发复","瞭如":"了如","瞭如指掌":"了如指掌","瞭然":"了然","瞭然於心":"了然于心","瞭若指掌":"了若指掌","瞭解":"了解","瞭解到":"了解到","示覆":"示复","稟覆":"禀复","答覆":"答复","篤麼":"笃麽","簡單明瞭":"简单明了","籌畫":"筹划","素藉":"素借","老態龍鍾":"老态龙钟","肘手鍊足":"肘手链足","茵藉":"茵借","萬鍾":"万锺","蕓薹":"芸薹","蕩覆":"荡复","蕭乾":"萧乾","藉代":"借代","藉以":"借以","藉助":"借助","藉助於":"借助于","藉卉":"借卉","藉口":"借口","藉喻":"借喻","藉寇兵":"借寇兵","藉寇兵齎盜糧":"借寇兵赍盗粮","藉手":"借手","藉據":"借据","藉故":"借故","藉故推辭":"借故推辞","藉方":"借方","藉條":"借条","藉槁":"借槁","藉機":"借机","藉此":"借此","藉此機會":"借此机会","藉甚":"借甚","藉由":"借由","藉着":"借着","藉端":"借端","藉端生事":"借端生事","藉箸代籌":"借箸代筹","藉草枕塊":"借草枕块","藉詞":"借词","藉讀":"借读","藉資":"借资","衹得":"只得","衹見樹木":"只见树木","衹見樹木不見森林":"只见树木不见森林","袖裏乾坤":"袖里乾坤","覆上":"复上","覆住":"复住","覆信":"复信","覆冒":"复冒","覆呈":"复呈","覆命":"复命","覆墓":"复墓","覆宗":"复宗","覆帳":"复帐","覆幬":"复帱","覆成":"复成","覆按":"复按","覆文":"复文","覆杯":"复杯","覆校":"复校","覆瓿":"复瓿","覆盂":"复盂","覆盤":"覆盘","覆育":"复育","覆蕉尋鹿":"复蕉寻鹿","覆逆":"复逆","覆醢":"复醢","覆醬瓿":"复酱瓿","覆電":"复电","覆露":"复露","覆鹿尋蕉":"复鹿寻蕉","覆鹿遺蕉":"复鹿遗蕉","覆鼎":"复鼎","見覆":"见复","計畫":"计划","變徵":"变徵","變徵之聲":"变徵之声","變徵之音":"变徵之音","貂覆額":"貂复额","買臣覆水":"买臣复水","踅門瞭戶":"踅门了户","躪藉":"躏借","酒逢知己千鍾少":"酒逢知己千锺少","酒逢知己千鍾少話不投機半句多":"酒逢知己千锺少话不投机半句多","醞藉":"酝借","重覆":"重复","金鍊":"金链","鈞覆":"钧复","鉅子":"钜子","鉅萬":"钜万","鉅防":"钜防","鉸鍊":"铰链","銀鍊":"银链","錢鍾書":"钱锺书","鍊墜":"链坠","鍊子":"链子","鍊形":"链形","鍊條":"链条","鍊錘":"链锤","鍊鎖":"链锁","鍛鍾":"锻锺","鍾繇":"钟繇","鍾萬梅":"锺万梅","鍾重發":"锺重发","鍾鍛":"锺锻","鍾馗":"锺馗","鎖鍊":"锁链","鐵鍊":"铁链","鑽石項鍊":"钻石项链","雁杳魚沈":"雁杳鱼沉","雖覆能復":"虽覆能复","電覆":"电复","露覆":"露复","項鍊":"项链","頗覆":"颇复","頸鍊":"颈链","顛乾倒坤":"颠乾倒坤","顛倒乾坤":"颠倒乾坤","顧藉":"顾借","麼些族":"麽些族","黄鍾公":"黄锺公","龍鍾":"龙钟"};
  const ZH_TS_PHRASE_RE = new RegExp(
    Object.keys(ZH_TS_PHRASES).sort((a, b) => b.length - a.length).map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
    'g'
  );

  function toSimplifiedChinese(value) {
    let text = String(value || '');
    if (!text) return '';
    text = text.replace(ZH_TS_PHRASE_RE, (match) => ZH_TS_PHRASES[match] || match);
    return text.replace(/[\u3400-\u9fff]/g, (char) => ZH_TS_CHARS[char] || char);
  }

  function decodeHtmlEntities(value) {
    const area = document.createElement('textarea');
    area.innerHTML = String(value || '');
    return area.value;
  }

  function splitTranslationChunks(paragraph, maxChars = 420) {
    const text = String(paragraph || '').trim();
    if (!text) return [];
    if (text.length <= maxChars) return [text];
    const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
    const chunks = [];
    let current = '';
    for (let sentence of sentences) {
      sentence = sentence.trim();
      if (!sentence) continue;
      if (sentence.length > maxChars) {
        if (current) { chunks.push(current); current = ''; }
        let rest = sentence;
        while (rest.length > maxChars) {
          let cut = rest.lastIndexOf(' ', maxChars);
          if (cut < maxChars * 0.55) cut = rest.lastIndexOf(',', maxChars);
          if (cut < maxChars * 0.55) cut = maxChars;
          chunks.push(rest.slice(0, cut + 1).trim());
          rest = rest.slice(cut + 1).trim();
        }
        if (rest) current = rest;
      } else if ((current + ' ' + sentence).trim().length <= maxChars) {
        current = (current + ' ' + sentence).trim();
      } else {
        if (current) chunks.push(current);
        current = sentence;
      }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function extractGoogleTranslation(payload) {
    if (Array.isArray(payload)) {
      return payload.map((item) => (Array.isArray(item) ? item.map((part) => String(part || '')).join('') : String(item || ''))).join('');
    }
    if (payload && typeof payload.translatedText === 'string') return payload.translatedText;
    return '';
  }

  async function translateChunkToChinese(chunk) {
    let firstError = null;
    try {
      const params = new URLSearchParams({ client: 'dict-chrome-ex', sl: 'en', tl: 'zh-CN', q: chunk });
      const response = await fetch(`https://clients5.google.com/translate_a/t?${params.toString()}`, {
        signal: AbortSignal.timeout(18000),
      });
      if (!response.ok) throw new Error(`Google 翻译请求失败（${response.status}）`);
      const payload = await response.json();
      const translated = toSimplifiedChinese(decodeHtmlEntities(extractGoogleTranslation(payload)).trim());
      if (translated) return translated;
      throw new Error('Google 翻译返回为空');
    } catch (error) {
      firstError = error;
    }
    try {
      const params = new URLSearchParams({ q: chunk, langpair: 'en|zh-CN' });
      const response = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`, {
        signal: AbortSignal.timeout(18000),
      });
      if (!response.ok) throw new Error(`备用翻译请求失败（${response.status}）`);
      const data = await response.json();
      const translated = toSimplifiedChinese(decodeHtmlEntities(String(data?.responseData?.translatedText || '').trim()));
      if (translated && !/MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID/i.test(translated)) return translated;
      throw new Error('备用翻译暂不可用');
    } catch (error) {
      throw new Error(`在线翻译暂时不可用：${(firstError && firstError.message) || error.message || '请稍后重试'}`);
    }
  }

  async function translateEnglishToChinese(text) {
    const paragraphs = String(text || '').split(/\r?\n+/).map((item) => item.trim()).filter(Boolean);
    if (!paragraphs.length) throw new Error('没有可翻译的英文内容');
    const translatedParagraphs = [];
    for (const paragraph of paragraphs) {
      const chunks = splitTranslationChunks(paragraph, 420);
      const parts = [];
      for (const chunk of chunks) {
        parts.push(await translateChunkToChinese(chunk));
        await new Promise((resolve) => window.setTimeout(resolve, 120));
      }
      translatedParagraphs.push(parts.join(''));
    }
    return translatedParagraphs.join('\n\n');
  }

  function essayTranslationHtml(essay) {
    const currentContent = String($('#essayContent')?.value || essay?.content || '').trim();
    const model = state.essays.modelEssay || state.essays.modelDraft || (essay ? generateModelEssay(essay.title || '', currentContent) : null);
    const modelZh = model?.essayZh || '';
    const hasTranslation = Boolean(state.essays.originalTranslation && state.essays.originalTranslationSource === currentContent);
    let originalHtml = '';
    if (state.essays.originalTranslationBusy) {
      originalHtml = '<div class="report-loading"><span class="mini-spinner"></span><span>正在把原作文翻译成中文…</span></div>';
    } else if (hasTranslation) {
      const paragraphs = state.essays.originalTranslation.split(/\n+/).filter(Boolean).map((item) => `<p>${esc(item)}</p>`).join('');
      originalHtml = `<div class="report-text model-essay-text model-translation-text">${paragraphs}</div>
        <div class="report-actions">
          <button class="btn btn-primary" type="button" data-action="copy-essay" data-field="originalTranslation">${icon('copy')}复制原作文翻译</button>
          <button class="btn btn-secondary" type="button" data-action="translate-original-essay">${icon('refresh')}重新翻译</button>
        </div>`;
    } else {
      originalHtml = `${state.essays.originalTranslationError ? `<p class="report-note warning">${esc(state.essays.originalTranslationError)}</p>` : '<p class="report-note">点击下方按钮，将当前原作文翻译为中文；长文会自动分段翻译。</p>'}
        <div class="report-actions"><button class="btn btn-primary" type="button" data-action="translate-original-essay">${icon('link')}翻译原作文</button></div>`;
    }
    const modelParagraphs = String(modelZh).split(/\n+/).filter(Boolean).map((item) => `<p>${esc(item)}</p>`).join('');
    return `<div class="translation-block">
      <div class="report-block">
        <p class="report-subtitle">${icon('file')}原作文中文翻译</p>
        ${originalHtml}
      </div>
      <div class="report-block">
        <p class="report-subtitle">${icon('spark')}范文中文翻译</p>
        <div class="report-text model-essay-text model-translation-text">${modelParagraphs || '<p>暂无范文翻译。</p>'}</div>
        <div class="report-actions"><button class="btn btn-secondary" type="button" data-action="copy-essay" data-field="modelEssayZh">${icon('copy')}复制范文翻译</button></div>
      </div>
    </div>`;
  }

  async function translateOriginalEssay(force = false) {
    const essay = state.essays.current;
    const content = String($('#essayContent')?.value || essay?.content || '').trim();
    if (!content) {
      toast('请先输入英语作文正文', 'error');
      return;
    }
    if (!force && state.essays.originalTranslation && state.essays.originalTranslationSource === content) return;
    if (state.essays.originalTranslationBusy) return;
    state.essays.originalTranslationBusy = true;
    state.essays.originalTranslationError = '';
    renderEssayReport(state.essays.current);
    try {
      const translated = await translateEnglishToChinese(content);
      state.essays.originalTranslation = translated;
      state.essays.originalTranslationSource = content;
      state.essays.originalTranslationBusy = false;
      state.essays.originalTranslationError = '';
      renderEssayReport(state.essays.current);
      toast('原作文已翻译成中文', 'success', 3000);
    } catch (error) {
      state.essays.originalTranslationBusy = false;
      state.essays.originalTranslationError = error.name === 'TimeoutError' || error.name === 'AbortError'
        ? '在线翻译超时，请检查网络后重试。'
        : (error.message || '在线翻译暂时不可用，请稍后重试。');
      renderEssayReport(state.essays.current);
      toast(state.essays.originalTranslationError, 'warning', 5200);
    }
  }


  function essayModelHtml(model) {
    if (!model) return '';
    const keywordText = model.keywords?.length ? model.keywords.join(' · ') : '根据题目概括';
    const outlineHtml = model.outline.map((item) => `<li><strong>${esc(item.stage)}：</strong>${esc(item.detail)}<br><span class="mini-en">句型：${esc(item.starter)}</span></li>`).join('');
    const vocabHtml = model.vocab.map((item) => `<span class="model-vocab-chip">${esc(item.en)} · ${esc(item.zh)}</span>`).join('');
    const paragraphHtml = model.paragraphs.map((paragraph) => `<p>${esc(paragraph)}</p>`).join('');
    const paragraphZhHtml = (model.paragraphsZh || []).map((paragraph) => `<p>${esc(paragraph)}</p>`).join('');
    return `<div class="model-analysis-grid">
      <article class="model-analysis-card"><span>主题方向</span><strong>${esc(model.themeLabel)}</strong><p>${esc(model.angleZh)}</p></article>
      <article class="model-analysis-card"><span>写作任务</span><strong>${esc(model.taskType)}</strong><p>关键词：${esc(keywordText)}</p></article>
      <article class="model-analysis-card"><span>推荐立场</span><strong>${esc(model.stanceZh)}</strong><p>先明确观点，再围绕理由、例子和让步展开论证。</p></article>
    </div>
    <div class="report-block">
      <p class="report-subtitle">${icon('spark')}全面思考与写作提纲</p>
      <ol class="model-outline">${outlineHtml}</ol>
    </div>
    <div class="report-block">
      <p class="report-subtitle">${icon('file')}题目范文 <span class="count-pill">${model.wordCount} 词</span></p>
      <div class="report-text model-essay-text">${paragraphHtml}</div>
      <div class="report-actions">
        <button class="btn btn-primary" type="button" data-action="copy-essay" data-field="modelEssay">${icon('copy')}复制范文</button>
        <button class="btn btn-secondary" type="button" data-action="copy-essay" data-field="modelEssayZh">${icon('copy')}复制范文翻译</button>
      </div>
    </div>
    <div class="report-block">
      <p class="report-subtitle">${icon('link')}范文中文翻译</p>
      <div class="report-text model-essay-text model-translation-text">${paragraphZhHtml}</div>
    </div>
    <div class="report-block">
      <p class="report-subtitle">${icon('check-circle')}亮点表达</p>
      <div class="model-vocab-list">${vocabHtml}</div>
    </div>
    <p class="report-note">${esc(model.guidance)}</p>`;
  }

  function handleGenerateModelEssay() {
    const title = $('#essayTitle').value.trim();
    if (!title) {
      toast('请先填写作文题目，再生成范文', 'error');
      $('#essayTitle').focus();
      return;
    }
    const model = generateModelEssay(title, $('#essayContent').value);
    state.essays.modelDraft = model;
    if (state.essays.current) {
      state.essays.modelEssay = model;
      state.essays.reportTab = 'model';
    }
    renderEssayReport(state.essays.current);
    toast('已根据题目生成审题思路和范文', 'success', 4200);
    if (window.innerWidth <= 1220) {
      window.setTimeout(() => $('.essay-report-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    }
  }

  function handleEssayTitleInput() {
    state.essays.modelDraft = null;
    state.essays.modelEssay = null;
    if (!state.essays.current && state.essays.reportTab === 'model') state.essays.reportTab = 'overview';
    markEssayDirty();
    if (!state.essays.current) renderEssayReport(null);
  }


  function applyBlankEssay(day) {
    const dateValue = day || todayString();
    state.essays.current = null;
    state.essays.editorDate = dateValue;
    state.essays.dirty = false;
    state.essays.reportTab = 'overview';
    state.essays.modelDraft = null;
    state.essays.modelEssay = null;
    state.essays.originalTranslation = '';
    state.essays.originalTranslationSource = '';
    state.essays.originalTranslationBusy = false;
    state.essays.originalTranslationError = '';
    $('#essayDate').value = dateValue;
    $('#essayTitle').value = '';
    $('#essayContent').value = '';
    $('#essayDeleteBtn').classList.add('hidden');
    $('#essayEditorSubtitle').textContent = `${formatGroupTitle(dateValue)} · 还没有作文，写下第一篇吧。`;
    $('#essayGradeBtnText').textContent = '保存并按四级评分';
    setEssaySaveState('', '未保存');
    updateEssayWordCount();
    renderEssayReport(null);
    renderEssayHistory();
  }

  function applyEssayToEditor(essay) {
    state.essays.current = essay;
    state.essays.editorDate = essay.entryDate;
    state.essays.dirty = false;
    state.essays.reportTab = 'overview';
    state.essays.modelDraft = null;
    state.essays.modelEssay = generateModelEssay(essay.title || '', essay.content || '');
    state.essays.originalTranslation = '';
    state.essays.originalTranslationSource = '';
    state.essays.originalTranslationBusy = false;
    state.essays.originalTranslationError = '';
    $('#essayDate').value = essay.entryDate;
    $('#essayTitle').value = essay.title || '';
    $('#essayContent').value = essay.content || '';
    $('#essayDeleteBtn').classList.remove('hidden');
    $('#essayEditorSubtitle').textContent = `${formatGroupTitle(essay.entryDate)} · 可以继续修改后重新评分。`;
    $('#essayGradeBtnText').textContent = '保存修改并重新评分';
    setEssaySaveState('saved', `已保存 · ${formatEssayUpdatedAt(essay.updatedAt) || '刚刚'}`);
    updateEssayWordCount();
    renderEssayReport(essay);
    renderEssayHistory();
    renderEssayMiniStats();
  }

  async function loadEssayForDate(day) {
    const targetDate = day || todayString();
    const sequence = ++state.essays.loadSeq;
    try {
      const data = await api(`/api/essays/by-date?date=${encodeURIComponent(targetDate)}`);
      if (sequence !== state.essays.loadSeq) return;
      if (data?.essay) applyEssayToEditor(data.essay);
      else applyBlankEssay(targetDate);
    } catch (error) {
      if (sequence !== state.essays.loadSeq || error instanceof AuthError) return;
      toast(error.message || '暂时无法载入这一天的作文', 'error');
    }
  }

  async function loadEssayList() {
    const sequence = ++state.essays.listSeq;
    state.essays.listLoading = true;
    try {
      const data = await api('/api/essays?limit=120');
      if (sequence !== state.essays.listSeq) return;
      state.essays.list = data.essays || [];
      state.essays.listLoading = false;
      renderEssayHistory();
      renderEssayMiniStats();
    } catch (error) {
      state.essays.listLoading = false;
      if (!(error instanceof AuthError)) console.error(error);
    }
  }

  function renderEssayHistory() {
    const container = $('#essayHistory');
    if (!container) return;
    const essays = state.essays.list || [];
    $('#essayHistoryCount').textContent = `${essays.length} 篇`;
    if (!essays.length) {
      container.innerHTML = `<div class="essay-history-empty"><strong>还没有作文记录</strong>在左侧写下第一篇英语议论文，保存后会自动出现在这里。</div>`;
      return;
    }
    const activeId = state.essays.current?.id || null;
    container.innerHTML = essays.map((essay) => {
      const band = essay.band || {};
      return `<button class="essay-history-card ${activeId === essay.id ? 'active' : ''}" type="button" data-action="open-essay" data-essay-id="${essay.id}">
        <div class="essay-history-top">
          <span class="essay-history-date">${esc(formatMonthDay(essay.entryDate))} · ${esc(relativeDay(essay.entryDate))}</span>
          <span class="essay-history-score">${Number(essay.score || 0).toFixed(1)}<small>/ 15</small></span>
        </div>
        <h3>${esc(essay.title)}</h3>
        <p>${esc(essay.excerpt || '')}</p>
        <div class="essay-history-foot">
          <span>${Number(essay.wordCount || 0)} 词</span>
          <span>${Number(essay.score1065 || 0).toFixed(1)} / 106.5</span>
          <span class="band">${esc(band.label || '')}</span>
        </div>
      </button>`;
    }).join('');
  }

  function markEssayDirty() {
    if (state.essays.busy) return;
    state.essays.dirty = true;
    setEssaySaveState('dirty', '有未保存修改');
    $('#essayReportStatus').textContent = state.essays.current ? '待重新评分' : '等待评分';
  }

  function handleEssayDateChange(event) {
    const targetDate = event.target.value;
    if (!targetDate) return;
    const currentDate = state.essays.editorDate || todayString();
    if (state.essays.dirty) {
      $('#essayDate').value = currentDate;
      openConfirm({
        title: '切换日期会丢弃未保存的修改？',
        message: `将载入 ${formatMonthDay(targetDate)} 的作文，当前尚未保存的修改不会保留。`,
        confirmLabel: '载入所选日期',
        action: async () => {
          state.essays.dirty = false;
          await loadEssayForDate(targetDate);
        },
      });
      return;
    }
    loadEssayForDate(targetDate);
  }

  async function handleOpenEssay(essayId) {
    if (!essayId) return;
    if (state.essays.current?.id === essayId) return;
    const loadEssay = async () => {
      try {
        state.essays.dirty = false;
        const essay = await api(`/api/essays/${essayId}`);
        applyEssayToEditor(essay);
        if (window.innerWidth <= 1220) {
          $('.essay-editor-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } catch (error) {
        if (!(error instanceof AuthError)) toast(error.message || '无法打开这篇作文', 'error');
      }
    };
    if (state.essays.dirty) {
      openConfirm({
        title: '打开其他作文会丢弃未保存的修改？',
        message: '当前作文还没有重新评分，切换后本次修改不会保留。',
        confirmLabel: '继续打开',
        action: loadEssay,
      });
    } else {
      await loadEssay();
    }
  }

  function handleReturnToTodayEssay() {
    const targetDate = todayString();
    if (state.essays.editorDate === targetDate && !state.essays.dirty) {
      toast('当前已经是今日作文', 'info');
      return;
    }
    const loadToday = async () => {
      state.essays.dirty = false;
      await loadEssayForDate(targetDate);
      if (window.innerWidth <= 1220) $('.essay-editor-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (state.essays.dirty) {
      openConfirm({
        title: '回到今日作文？',
        message: '当前尚未保存的修改会被丢弃。',
        confirmLabel: '回到今日作文',
        action: loadToday,
      });
    } else {
      loadToday();
    }
  }


  function setEssayBusy(busy) {
    state.essays.busy = busy;
    ['#essayTitle', '#essayContent', '#essayDate', '#essayOnlineCheck', '#essayModelBtn'].forEach((selector) => {
      const element = $(selector);
      if (element) element.disabled = busy;
    });
    const button = $('#essayGradeBtn');
    if (button) button.disabled = busy;
  }

  function essayDimensionHtml(dimensions) {
    if (!dimensions || !dimensions.length) return '';
    return `<div class="dimension-list">${dimensions.map((dimension) => {
      const max = Number(dimension.max || 1);
      const percent = Math.max(0, Math.min(100, Math.round((Number(dimension.score || 0) / max) * 100)));
      return `<div class="dimension-row">
        <div class="dimension-head"><strong>${esc(dimension.name || '')}</strong><span>${Number(dimension.score || 0).toFixed(1)} / ${Number(max).toFixed(1)}</span></div>
        <div class="dimension-bar"><div class="dimension-fill" style="width:${percent}%"></div></div>
        <p>${esc(dimension.comment || '')}</p>
      </div>`;
    }).join('')}</div>`;
  }

  function essayOverviewHtml(feedback) {
    const strengths = feedback.strengths || [];
    const suggestions = feedback.suggestions || [];
    const issues = feedback.issues || [];
    const penalties = feedback.penalties || [];
    const issueTypeLabels = { grammar: '语法', spelling: '拼写', punctuation: '标点', casing: '大小写', repetition: '重复', style: '表达' };
    const noteParts = [];
    if (feedback.wordCountNote) noteParts.push(feedback.wordCountNote);
    if (feedback.adjustmentNote) noteParts.push(feedback.adjustmentNote);
    if (penalties.length) noteParts.push(`篇幅与完整性调整：${penalties.join('；')}`);
    const noteHtml = noteParts.length
      ? `<p class="report-note ${penalties.length ? 'warning' : ''}">${esc(noteParts.join(' '))}</p>`
      : '';
    const strengthHtml = strengths.length
      ? `<div class="report-block">
          <p class="report-subtitle">${icon('check-circle')}做得好的地方</p>
          <ul class="strength-list">${strengths.map((item) => `<li>${icon('check')}<span>${esc(item)}</span></li>`).join('')}</ul>
        </div>`
      : '';
    const suggestionHtml = suggestions.length
      ? `<div class="report-block">
          <p class="report-subtitle">${icon('spark')}提分建议</p>
          <div class="suggestion-list">${suggestions.map((item, index) => `<div class="suggestion-card">
            <span class="suggestion-index">${index + 1}</span>
            <div><h4>${esc(item.title || '')}</h4><p>${esc(item.detail || '')}</p>${item.example ? `<div class="suggestion-example">${esc(item.example)}</div>` : ''}</div>
          </div>`).join('')}</div>
        </div>`
      : '';
    const issueHtml = `<div class="report-block">
      <p class="report-subtitle">${icon('search')}具体问题清单（${issues.length}）</p>
      ${issues.length ? `<div class="issue-list">${issues.map((issue) => {
        const typeLabel = issueTypeLabels[issue.type] || '语言';
        const classKey = issue.type === 'style' ? 'style' : (issue.severity === 'major' ? 'major' : 'minor');
        const severityLabel = issue.severity === 'major' ? '重点修改' : (issue.type === 'style' ? '表达润色' : '次要问题');
        return `<div class="issue-item ${classKey}">
          <div class="issue-head"><span class="issue-tag ${classKey}">${esc(typeLabel)}</span><span class="issue-tag minor">${esc(severityLabel)}</span></div>
          <blockquote>${esc(issue.excerpt || '')}</blockquote>
          <p>${esc(issue.message || '')}</p>
          <p class="issue-suggestion">建议：${esc(issue.suggestion || '')}</p>
        </div>`;
      }).join('')}</div>` : '<p class="report-note">未发现明显语法、拼写、标点或表达问题。</p>'}
    </div>`;
    return `${noteHtml}${strengthHtml}${suggestionHtml}${issueHtml}`;
  }

  function essayCorrectedHtml(feedback) {
    const check = feedback.grammarCheck || {};
    const text = feedback.correctedText || state.essays.current?.correctedText || '';
    return `<p class="report-note">${esc(check.message || '纠错稿会修正语法、拼写、大小写和标点，但不改变原文主要观点。')}</p>
      <div class="report-block">
        <p class="report-subtitle">${icon('check')}语法与拼写纠错稿</p>
        <div class="report-text">${esc(text || '没有可显示的纠错稿。')}</div>
      </div>
      <div class="report-actions">
        <button class="btn btn-primary" type="button" data-action="copy-essay" data-field="correctedText">${icon('copy')}复制纠错稿</button>
      </div>`;
  }

  function essayRevisedHtml(essay, feedback) {
    const text = essay.revisedText || feedback.revisedText || '';
    const upgrades = feedback.upgrades || [];
    const upgradeHtml = upgrades.length
      ? `<div class="upgrade-list">${upgrades.slice(0, 12).map((item) => `<span class="upgrade-chip">${esc(item.from || '')} <strong>→ ${esc(item.to || '')}</strong></span>`).join('')}</div>`
      : '';
    return `<p class="report-note">${esc(feedback.revisionNote || '')}</p>
      ${upgradeHtml}
      <div class="report-block">
        <p class="report-subtitle">${icon('spark')}四级表达润色稿</p>
        <div class="report-text">${esc(text || '没有可显示的润色稿。')}</div>
      </div>
      <div class="report-actions">
        <button class="btn btn-primary" type="button" data-action="copy-essay" data-field="revisedText">${icon('copy')}复制润色稿</button>
      </div>`;
  }

  function renderEssayReport(essay) {
    const container = $('#essayReport');
    const status = $('#essayReportStatus');
    if (!container) return;
    if (!essay) {
      if (state.essays.modelDraft) {
        status.className = 'count-pill';
        status.textContent = '题目范文';
        container.innerHTML = essayModelHtml(state.essays.modelDraft);
        return;
      }
      status.className = 'count-pill';
      status.textContent = '等待评分';
      container.innerHTML = `<div class="report-empty">
        <div class="empty-illustration">${icon('edit')}</div>
        <h3>提交后查看四级评分报告</h3>
        <p>系统会按四级写作 15 分制，从切题与内容、结构与连贯、词汇与表达、语法与规范四个维度评分，并生成纠错稿、润色稿和题目范文。</p>
        <p>也可以先填写题目，点击「根据题目看范文」，提前查看审题思路和参考范文。</p>
      </div>`;
      return;
    }
    const feedback = essay.feedback || {};
    const band = essay.band || feedback.band || {};
    const dimensions = feedback.dimensions || [];
    const grammarCheck = feedback.grammarCheck || {};
    const modeLabel = grammarCheck.mode === 'online' ? '在线语法检查' : '本机规则检查';
    status.className = 'count-pill';
    status.textContent = grammarCheck.mode === 'online' ? '在线评分' : '本机评分';
    if (!state.essays.modelEssay || state.essays.modelEssay.title !== String(essay.title || '').trim()) {
      state.essays.modelEssay = generateModelEssay(essay.title || '', essay.content || '');
    }
    const modelEssay = state.essays.modelEssay;
    const activeTab = state.essays.reportTab || 'overview';
    let tabHtml = '';
    if (activeTab === 'corrected') {
      tabHtml = essayCorrectedHtml(feedback);
    } else if (activeTab === 'revised') {
      tabHtml = essayRevisedHtml(essay, feedback);
    } else if (activeTab === 'model') {
      tabHtml = essayModelHtml(modelEssay);
    } else if (activeTab === 'translation') {
      tabHtml = essayTranslationHtml(essay);
    } else {
      tabHtml = essayOverviewHtml(feedback);
    }
    container.innerHTML = `<div class="score-hero">
      <div class="score-top">
        <div class="score-number"><strong>${Number(essay.score || 0).toFixed(1)}</strong><span>/ 15</span></div>
        <div class="score-summary">
          <span class="band-pill">${icon('check-circle')}${esc(band.label || '已评分')} · ${esc(band.band || '')}</span>
          <div class="converted">写作折算 <strong>${Number(essay.score1065 || 0).toFixed(1)}</strong> / 106.5</div>
        </div>
      </div>
      <p class="score-reason">${esc(feedback.gradeReason || '')}</p>
      <div class="score-meta">
        <span>${icon('file')}${Number(essay.wordCount || 0)} 词</span>
        <span>${icon('edit')}${Number(feedback.paragraphCount || 0)} 段</span>
        <span>${icon('spark')}${esc(modeLabel)}</span>
        <span>${icon('clock')}${esc(formatEssayUpdatedAt(essay.updatedAt) || '刚刚')}</span>
      </div>
    </div>
    ${essayDimensionHtml(dimensions)}
    <div class="report-tabs" role="tablist" aria-label="作文批改报告">
      <button class="report-tab ${activeTab === 'overview' ? 'active' : ''}" type="button" data-action="essay-tab" data-tab="overview">评分建议</button>
      <button class="report-tab ${activeTab === 'corrected' ? 'active' : ''}" type="button" data-action="essay-tab" data-tab="corrected">纠错稿</button>
      <button class="report-tab ${activeTab === 'revised' ? 'active' : ''}" type="button" data-action="essay-tab" data-tab="revised">润色稿</button>
      <button class="report-tab ${activeTab === 'model' ? 'active' : ''}" type="button" data-action="essay-tab" data-tab="model">审题范文</button>
      <button class="report-tab ${activeTab === 'translation' ? 'active' : ''}" type="button" data-action="essay-tab" data-tab="translation">中文翻译</button>
    </div>
    <div class="report-tab-panel">
      ${tabHtml}
      <div class="report-actions">
        <button class="btn btn-secondary" type="button" data-action="essay-regrade">${icon('refresh')}重新评分</button>
        <button class="btn btn-ghost" type="button" data-action="essay-request-delete">${icon('trash')}删除作文</button>
      </div>
    </div>`;
  }

  async function handleCopyEssay(field) {
    const essay = state.essays.current;
    const isModel = field === 'modelEssay';
    const isModelZh = field === 'modelEssayZh';
    const isOriginalTranslation = field === 'originalTranslation';
    if (!essay && !isModel && !isModelZh) return;
    const isCorrected = field === 'correctedText';
    let text = '';
    if (isModel) text = state.essays.modelEssay?.essay || state.essays.modelDraft?.essay || '';
    else if (isModelZh) text = state.essays.modelEssay?.essayZh || state.essays.modelDraft?.essayZh || '';
    else if (isOriginalTranslation) text = state.essays.originalTranslation || '';
    else text = isCorrected ? (essay.correctedText || essay.feedback?.correctedText || '') : (essay.revisedText || essay.feedback?.revisedText || '');
    if (!text) {
      toast('没有可复制的内容', 'warning');
      return;
    }
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.left = '-9999px';
      document.body.appendChild(helper);
      helper.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      helper.remove();
    }
    const label = isModel ? '题目范文已复制' : (isModelZh ? '范文翻译已复制' : (isOriginalTranslation ? '原作文翻译已复制' : (isCorrected ? '纠错稿已复制' : '润色稿已复制')));
    toast(copied ? label : '浏览器阻止了复制，请手动选择文本', copied ? 'success' : 'warning');
  }

  function requestDeleteEssay() {
    const essay = state.essays.current;
    if (!essay) return;
    const essayId = essay.id;
    const editorDate = essay.entryDate;
    openConfirm({
      title: `确认删除《${essay.title}》？`,
      message: '这篇作文、评分报告、纠错稿和润色稿都会永久删除，无法恢复。',
      confirmLabel: '确认删除',
      action: async () => {
        await api(`/api/essays/${essayId}`, { method: 'DELETE' });
        state.essays.dirty = false;
        toast('作文已删除', 'success');
        await loadEssayForDate(editorDate);
        await Promise.allSettled([loadEssayList(), loadStats()]);
      },
    });
  }

  async function handleEssaySubmit(event) {
    event.preventDefault();
    if (state.essays.busy) return;
    const entryDate = $('#essayDate').value || todayString();
    const title = $('#essayTitle').value.trim();
    const content = $('#essayContent').value.trim();
    const online = $('#essayOnlineCheck').checked;
    if (!title) {
      toast('请先填写作文题目', 'error');
      $('#essayTitle').focus();
      return;
    }
    if (!content) {
      toast('请先输入英语作文正文', 'error');
      $('#essayContent').focus();
      return;
    }
    const wordCount = countEnglishWords(content);
    if (wordCount < 12) {
      toast('英文正文太短，至少输入 12 个英文单词后再评分', 'error');
      $('#essayContent').focus();
      return;
    }
    const currentId = state.essays.current?.id || null;
    state.essays.dirty = true;
    setEssayBusy(true);
    setEssaySaveState('busy', '正在评分与润色…');
    $('#essayGradeBtnText').textContent = '正在评分与润色…';
    $('#essayReportStatus').textContent = '批改中';
    $('#essayReport').innerHTML = '<div class="report-loading"><span class="mini-spinner"></span><span>正在分析篇章结构、语法、词汇并生成修改稿…</span></div>';
    try {
      const body = { entryDate, title, content, online };
      const essay = currentId
        ? await api(`/api/essays/${currentId}`, { method: 'PUT', body })
        : await api('/api/essays', { method: 'POST', body });
      state.essays.busy = false;
      applyEssayToEditor(essay);
      toast(`评分完成：${Number(essay.score).toFixed(1)} / 15（折算 ${Number(essay.score1065).toFixed(1)} 分）`, 'success', 5200);
      if (window.innerWidth <= 1220) {
        window.setTimeout(() => $('.essay-report-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
      }
      await Promise.allSettled([loadEssayList(), loadStats()]);
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message || '评分失败，请稍后重试', 'error', 5200);
      renderEssayReport(state.essays.current);
      $('#essayReportStatus').textContent = state.essays.current ? '待重新评分' : '等待评分';
      setEssaySaveState('dirty', '保存失败，修改仍在');
    } finally {
      setEssayBusy(false);
      if (!state.essays.busy && !state.essays.current) $('#essayGradeBtnText').textContent = '保存并按四级评分';
      else if (!state.essays.busy) $('#essayGradeBtnText').textContent = '保存修改并重新评分';
    }
  }

  async function downloadExport(kind) {
    const files = { csv: 'export.csv', json: 'export.json', essays: 'essays/export.csv' };
    const names = { csv: `vocab-review-${todayString()}.csv`, json: `vocab-backup-${todayString()}.json`, essays: `essays-${todayString()}.csv` };
    const messages = {
      csv: '正在下载 CSV 词库…', json: '正在下载完整 JSON 备份…', essays: '正在下载作文档案 CSV…',
    };
    const file = files[kind] || files.csv;
    try {
      const token = getSessionToken();
      const response = await fetch(appUrl(`/api/${file}?today=${encodeURIComponent(todayString())}`), {
        headers: token ? { 'X-Vocab-Session': token } : {},
      });
      if (!response.ok) throw new Error(`下载失败（${response.status}）`);
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = names[kind] || names.csv;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
      toast(messages[kind] || messages.csv, 'success');
    } catch (error) {
      if (!(error instanceof AuthError)) toast(error.message || '导出失败，请稍后重试', 'error');
    }
  }

  // -----------------------------------------------------------------------
  // Deep reading: viewpoint sentences, complex sentences, structure, vocabulary
  // -----------------------------------------------------------------------

  const READING_STOPWORDS = new Set([
    ...ESSAY_TITLE_STOPWORDS,
    'about', 'above', 'after', 'again', 'against', 'all', 'almost', 'along', 'already', 'also', 'although',
    'always', 'among', 'another', 'any', 'because', 'before', 'being', 'below', 'between', 'both', 'but',
    'came', 'come', 'could', 'day', 'did', 'does', 'done', 'down', 'during', 'each', 'even', 'every', 'few',
    'first', 'for', 'from', 'further', 'get', 'give', 'given', 'go', 'going', 'good', 'got', 'great', 'had',
    'has', 'have', 'having', 'her', 'here', 'hers', 'high', 'him', 'his', 'how', 'however', 'if', 'into',
    'its', 'just', 'know', 'last', 'less', 'let', 'like', 'little', 'long', 'look', 'made', 'make', 'many',
    'may', 'me', 'might', 'more', 'most', 'much', 'must', 'my', 'near', 'need', 'never', 'new', 'next', 'no',
    'not', 'now', 'of', 'off', 'often', 'on', 'once', 'one', 'only', 'or', 'other', 'our', 'out', 'over',
    'own', 'part', 'per', 'put', 'quite', 'rather', 'really', 'said', 'same', 'say', 'see', 'seem', 'several',
    'she', 'should', 'show', 'since', 'some', 'still', 'such', 'take', 'than', 'that', 'the', 'their', 'them',
    'then', 'there', 'these', 'they', 'thing', 'things', 'think', 'this', 'those', 'though', 'through', 'thus',
    'time', 'to', 'too', 'two', 'under', 'until', 'up', 'upon', 'us', 'use', 'used', 'using', 'very', 'want',
    'was', 'way', 'we', 'well', 'were', 'what', 'when', 'where', 'whether', 'which', 'while', 'who', 'whole',
    'whom', 'whose', 'why', 'will', 'with', 'within', 'without', 'would', 'year', 'years', 'you', 'your'
  ]);

  const READING_ACADEMIC_WORDS = new Set([
    'significant', 'significance', 'essential', 'crucial', 'necessary', 'important', 'vital', 'beneficial', 'harmful',
    'advantage', 'disadvantage', 'benefit', 'drawback', 'influence', 'impact', 'consequence', 'phenomenon', 'perspective',
    'evidence', 'demonstrate', 'illustrate', 'indicate', 'suggest', 'emphasize', 'highlight', 'analyze', 'evaluate',
    'potential', 'effective', 'efficiency', 'strategy', 'approach', 'solution', 'measure', 'policy', 'environment',
    'sustainable', 'technology', 'education', 'individual', 'society', 'community', 'responsibility', 'development',
    'innovation', 'opportunity', 'challenge', 'pressure', 'motivation', 'cultivate', 'promote', 'encourage', 'ensure',
    'maintain', 'improve', 'contribute', 'participate', 'cooperation', 'competition', 'communication', 'awareness'
  ]);

  function readingSentences(text) {
    const normalized = String(text || '').replace(/\s+/g, ' ').trim();
    if (!normalized) return [];
    const matches = normalized.match(/[^.!?]+(?:[.!?]+|$)/g) || [normalized];
    return matches
      .map((item) => item.trim())
      .filter((item) => item.length > 2 && /[A-Za-z]/.test(item));
  }

  function readingParagraphs(text) {
    const raw = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!raw) return [];
    let paragraphs = raw.split(/\n\s*\n+/).map((item) => item.trim()).filter(Boolean);
    if (paragraphs.length === 1) {
      const lines = raw.split(/\n+/).map((item) => item.trim()).filter(Boolean);
      if (lines.length > 1) paragraphs = lines;
    }
    if (paragraphs.length === 1) {
      const sentences = readingSentences(paragraphs[0]);
      if (sentences.length > 8) {
        const chunks = [];
        for (let index = 0; index < sentences.length; index += 4) {
          chunks.push(sentences.slice(index, index + 4).join(' '));
        }
        paragraphs = chunks;
      }
    }
    return paragraphs;
  }

  function readingRoleForParagraph(paragraph, index, total) {
    const lower = String(paragraph || '').toLowerCase();
    if (index === 0) return /[?？]/.test(paragraph) ? '提出问题' : '引入背景';
    if (index === total - 1 && /\b(in conclusion|to conclude|in summary|all in all|overall|therefore|thus)\b/.test(lower)) return '结论总结';
    if (/\b(in conclusion|to conclude|in summary|all in all|overall)\b/.test(lower)) return '结论总结';
    if (/\b(however|but|yet|although|though|nevertheless|nonetheless|on the other hand|whereas)\b/.test(lower)) return '转折让步';
    if (/\b(for example|for instance|such as|according to|a case in point|take .* as an example)\b/.test(lower)) return '举例论证';
    if (/\b(because|since|therefore|as a result|consequently|due to|lead to|cause)\b/.test(lower)) return '因果分析';
    if (/\b(i believe|i think|in my view|from my perspective|argue that|believe that|should|must|it is clear)\b/.test(lower)) return '观点表达';
    return '展开论证';
  }

  function readingOpinionScore(sentence) {
    const text = String(sentence || '');
    const lower = text.toLowerCase();
    let score = 0;
    if (/\b(i believe|i think|in my view|from my perspective|the author (?:argues|believes|claims|suggests)|this (?:shows|suggests|demonstrates)|it is (?:clear|obvious|evident)|the key (?:is|lies)|in conclusion|to conclude|in summary|therefore)\b/i.test(lower)) score += 4;
    if (/\b(should|must|ought to|need to|have to|important|essential|crucial|necessary|significant|vital|believe|argue|claim|suggest|emphasize|point out|beneficial|harmful|advantage|disadvantage)\b/i.test(lower)) score += 2;
    if (/^(this|these|therefore|however|moreover|in conclusion|as a result)\b/i.test(text.trim())) score += 1;
    if (/\b(best|worse|better|most|least|key|main|major|critical)\b/i.test(lower)) score += 1;
    return score;
  }

  function readingComplexProfile(sentence) {
    const text = String(sentence || '');
    const lower = text.toLowerCase();
    const wordCount = countEnglishWords(text);
    const profiles = [];
    if (/\b(although|though|even though|while|whereas|despite|in spite of)\b/i.test(lower)) {
      profiles.push({ type: '让步/对比从句', hint: '先找主句，再把 although/though/while/whereas 引导的让步或对比部分单独划出。' });
    }
    if (/\b(which|who|whom|whose)\b/i.test(lower) || (/\bthat\b/i.test(lower) && /\b(show|suggest|believe|argue|claim|evidence|fact|idea|view|reason|result)\b/i.test(lower))) {
      profiles.push({ type: '定语/名词性从句', hint: '先确定主句主语和谓语，再把 which/who/that 引导的从句看作修饰或宾语成分。' });
    }
    if (/\b(because|since|as a result|therefore|consequently|so that|due to)\b/i.test(lower)) {
      profiles.push({ type: '因果/结果关系', hint: '先找结果主句，再找 because/since/therefore/as a result 等表示原因或结果的连接部分。' });
    }
    if (/\b(if|unless|provided that|as long as)\b/i.test(lower)) {
      profiles.push({ type: '条件状语从句', hint: '把 if/unless 引导的条件部分先括起来，剩下的通常是主句。' });
    }
    if (/\b(when|whenever|before|after|until|as soon as)\b/i.test(lower)) {
      profiles.push({ type: '时间状语从句', hint: '先找主句动作，再看 when/before/after/until 等时间从句修饰了什么。' });
    }
    if (/\b(not only|but also|either|neither|both|and|but|yet|however)\b/i.test(lower) || text.includes(';')) {
      profiles.push({ type: '并列/转折复合句', hint: '按连接词或分号切成两个分句，分别找每个分句的主谓结构。' });
    }
    if (!profiles.length && wordCount >= 24) {
      profiles.push({ type: '多重修饰长句', hint: '先删除介词短语、分词短语和插入语，找到最核心的主谓宾结构。' });
    }
    const score = profiles.length * 2 + (wordCount >= 25 ? 2 : 0) + (wordCount >= 36 ? 1 : 0) + ((text.match(/,/g) || []).length >= 2 ? 1 : 0) + (text.includes(';') ? 2 : 0);
    return { profiles, score, wordCount };
  }

  function readingLemma(word) {
    let value = String(word || '').toLowerCase();
    if (value.length > 4 && value.endsWith('ies')) return value.slice(0, -3) + 'y';
    if (value.length > 5 && value.endsWith('ing')) return value.slice(0, -3);
    if (value.length > 4 && value.endsWith('ed')) return value.slice(0, -2);
    if (value.length > 4 && value.endsWith('es')) return value.slice(0, -2);
    if (value.length > 3 && value.endsWith('s') && !value.endsWith('ss')) return value.slice(0, -1);
    return value;
  }

  function readingKeyVocabulary(paragraphs) {
    const counts = new Map();
    const forms = new Map();
    for (const paragraph of paragraphs) {
      const tokens = String(paragraph).match(/[A-Za-z][A-Za-z'\-]{3,}/g) || [];
      for (const token of tokens) {
        const lower = token.toLowerCase().replace(/^['\-]+|['\-]+$/g, '');
        const lemma = readingLemma(lower);
        if (lemma.length < 4 || READING_STOPWORDS.has(lemma) || READING_STOPWORDS.has(lower)) continue;
        counts.set(lemma, (counts.get(lemma) || 0) + 1);
        if (!forms.has(lemma)) forms.set(lemma, lower);
      }
    }
    const ranked = [...counts.entries()].map(([word, count]) => {
      const display = forms.get(word) || word;
      const exam = READING_ACADEMIC_WORDS.has(word);
      const score = count * 3 + (word.length >= 8 ? 2 : 1) + (exam ? 8 : 0);
      return { word: display, lemma: word, count, score, exam };
    }).sort((a, b) => b.score - a.score || b.count - a.count || b.word.length - a.word.length);
    const examWords = ranked.filter((item) => item.exam).slice(0, 8);
    const generalWords = ranked.filter((item) => !item.exam).slice(0, Math.max(0, 12 - examWords.length));
    return [...examWords, ...generalWords];
  }

  function readingAnalyzeText(title, text) {
    const paragraphs = readingParagraphs(text);
    const paragraphTexts = paragraphs.map((paragraph) => String(paragraph).replace(/\s+/g, ' ').trim()).filter(Boolean);
    const sentenceEntries = [];
    paragraphTexts.forEach((paragraph, paragraphIndex) => {
      readingSentences(paragraph).forEach((sentence, localIndex) => {
        sentenceEntries.push({ text: sentence, paragraphIndex, localIndex });
      });
    });
    const allSentences = sentenceEntries.map((item) => item.text);
    const wordCount = countEnglishWords(text);
    const averageSentenceLength = allSentences.length ? Math.round((wordCount / allSentences.length) * 10) / 10 : 0;
    const tokens = String(text).match(/[A-Za-z]+/g) || [];
    const longWordRatio = tokens.length ? tokens.filter((word) => word.length >= 8).length / tokens.length : 0;
    const difficulty = averageSentenceLength >= 24 || longWordRatio >= 0.32
      ? '较难'
      : (averageSentenceLength >= 17 || longWordRatio >= 0.22 ? '中等' : '基础');

    const paragraphInfo = paragraphTexts.map((paragraph, index) => {
      const sentences = readingSentences(paragraph);
      const keySentence = (sentences.find((sentence) => countEnglishWords(sentence) >= 5) || sentences[0] || paragraph.slice(0, 220));
      return {
        number: index + 1,
        role: readingRoleForParagraph(paragraph, index, paragraphTexts.length),
        keySentence,
        wordCount: countEnglishWords(paragraph),
        text: paragraph,
        translation: '',
      };
    });

    const opinionCandidates = sentenceEntries.map((entry, index) => ({
      ...entry,
      order: index,
      score: readingOpinionScore(entry.text),
    })).filter((entry) => entry.score >= 2).sort((a, b) => b.score - a.score || a.order - b.order);
    const paragraphTheses = paragraphInfo.map((item, index) => ({
      en: item.keySentence,
      paragraph: index + 1,
      role: item.role,
      zh: '',
    }));
    const lastParagraph = Math.max(0, paragraphInfo.length - 1);
    const thesisCandidate = opinionCandidates.find((item) => item.paragraphIndex === 0 && item.score >= 4)
      || opinionCandidates.find((item) => item.paragraphIndex === lastParagraph && item.score >= 4)
      || opinionCandidates[0]
      || { text: paragraphInfo[lastParagraph]?.keySentence || paragraphInfo[0]?.keySentence || allSentences[0] || '', paragraphIndex: lastParagraph, score: 1 };
    const thesis = { en: thesisCandidate.text, paragraph: thesisCandidate.paragraphIndex + 1, zh: '' };
    const usedTheses = new Set([thesis.en, ...paragraphTheses.map((item) => item.en)]);
    const selectedOpinions = opinionCandidates
      .filter((item) => !usedTheses.has(item.text))
      .slice(0, 6)
      .sort((a, b) => a.order - b.order)
      .map((item) => ({
        en: item.text,
        paragraph: item.paragraphIndex + 1,
        reason: item.score >= 4 ? '含明确立场、判断或结论表达' : '含建议、评价或态度表达',
        zh: '',
      }));

    const complexRanked = sentenceEntries.map((entry, index) => {
      const profile = readingComplexProfile(entry.text);
      return { ...entry, order: index, ...profile };
    }).filter((entry) => entry.score >= 3).sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 5);
    if (complexRanked.length < 3) {
      const existing = new Set(complexRanked.map((item) => item.text));
      const extras = sentenceEntries.map((entry, index) => ({ ...entry, order: index, ...readingComplexProfile(entry.text) }))
        .filter((entry) => !existing.has(entry.text))
        .sort((a, b) => b.wordCount - a.wordCount || a.order - b.order)
        .slice(0, 3 - complexRanked.length);
      complexRanked.push(...extras);
    }
    const complexSentences = complexRanked.sort((a, b) => a.order - b.order).map((item) => ({
      en: item.text,
      paragraph: item.paragraphIndex + 1,
      type: item.profiles.map((profile) => profile.type).join(' / ') || '长句',
      hint: item.profiles.map((profile) => profile.hint).join(' '),
      zh: '',
      wordCount: item.wordCount,
    }));

    const vocab = readingKeyVocabulary(paragraphTexts).map((item) => ({ ...item, zh: '' }));
    const roles = paragraphInfo.map((item) => item.role);
    return {
      title: String(title || '').trim() || '未命名文章',
      text: String(text || '').trim(),
      paragraphs: paragraphTexts,
      paragraphInfo,
      roles,
      flow: roles.join(' → '),
      thesis,
      sectionTheses: paragraphTheses,
      opinions: selectedOpinions,
      complex: complexSentences,
      vocabulary: vocab,
      translation: paragraphTexts.map(() => ''),
      metrics: {
        wordCount,
        paragraphCount: paragraphTexts.length,
        sentenceCount: allSentences.length,
        averageSentenceLength,
        difficulty,
        longWordRatio: Math.round(longWordRatio * 100),
      },
      generatedAt: new Date().toISOString(),
    };
  }

  async function readingTranslateMany(items, concurrency = 3) {
    const unique = [];
    const indexByText = new Map();
    for (const item of items) {
      const text = String(item || '').trim();
      if (!text || indexByText.has(text)) continue;
      indexByText.set(text, unique.length);
      unique.push(text);
    }
    const results = new Array(unique.length).fill('');
    let cursor = 0;
    const worker = async () => {
      while (cursor < unique.length) {
        const index = cursor;
        cursor += 1;
        const text = unique[index];
        try {
          results[index] = await translateEnglishToChinese(text);
        } catch (error) {
          results[index] = `翻译暂不可用：${error.message || '请稍后重试'}`;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 120));
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => worker()));
    return { results, indexByText };
  }

  const READING_HISTORY_KEY = 'vocab_reading_history_v1';
  const READING_HISTORY_LIMIT = 30;

  function updateReadingReportStatus() {
    const status = $('#readingReportStatus');
    if (!status) return;
    if (state.reading.busy) { status.textContent = '分析中'; return; }
    if (state.reading.error) { status.textContent = '分析失败'; return; }
    if (!state.reading.analysis) { status.textContent = '等待分析'; return; }
    const analysis = state.reading.analysis;
    const words = Number(analysis.metrics?.wordCount || 0);
    const inputText = String($('#readingInput')?.value || '').trim();
    const analysisText = String(analysis.text || '').trim();
    if (inputText && inputText !== analysisText) {
      status.textContent = `已完成 · ${words} 词 · 文章已修改，请重新分析`;
      return;
    }
    const saveLabel = state.reading.saveState === 'saved'
      ? '已保存到云端'
      : state.reading.saveState === 'local'
        ? '仅保存本机'
        : state.reading.saveState === 'saving'
          ? '保存中'
          : '未保存';
    status.textContent = `已完成 · ${words} 词 · ${saveLabel}`;
  }

  async function loadReadingHistoryFromCloud() {
    if (state.reading.cloudLoaded) return;
    state.reading.cloudLoaded = true;
    try {
      const data = await api('/api/reading-articles?limit=50');
      const cloudEntries = (Array.isArray(data.articles) ? data.articles : []).map((article) => ({
        id: `cloud-${article.id}`,
        cloudId: Number(article.id),
        title: article.title || '未命名文章',
        text: article.text || '',
        createdAt: article.createdAt || new Date().toISOString(),
        updatedAt: article.updatedAt || article.createdAt || new Date().toISOString(),
        analysis: article.analysis || {},
      }));
      const cloudTexts = new Set(cloudEntries.map((entry) => String(entry.text || '').trim()));
      const localOnly = state.reading.history.filter((entry) => !entry.cloudId && !cloudTexts.has(String(entry.text || '').trim()));
      state.reading.history = [...cloudEntries, ...localOnly];
      state.reading.cloudAvailable = true;
      renderReadingHistory();
      let uploaded = 0;
      for (const entry of localOnly) {
        try {
          const oldId = entry.id;
          const saved = await api('/api/reading-articles', {
            method: 'POST',
            body: { title: entry.title, text: entry.text, analysis: entry.analysis },
          });
          entry.id = `cloud-${saved.id}`;
          entry.cloudId = Number(saved.id);
          entry.updatedAt = saved.updatedAt || entry.updatedAt;
          entry.analysis = saved.analysis || entry.analysis;
          if (state.reading.activeId === oldId) {
            state.reading.activeId = entry.id;
            state.reading.saveState = 'saved';
          }
          uploaded += 1;
        } catch (error) {
          if (error instanceof AuthError) break;
        }
      }
      if (uploaded) {
        persistReadingHistory();
        renderReadingHistory();
        renderReadingReport();
      }
    } catch (error) {
      state.reading.cloudAvailable = false;
      renderReadingHistory();
    }
  }

  function updateReadingSaveButton() {
    const button = $('#readingSaveBtn');
    const label = $('#readingSaveBtnText');
    if (!button) return;
    const saveState = state.reading.saveState || 'unsaved';
    const inputText = String($('#readingInput')?.value || '').trim();
    const analysisText = String(state.reading.analysis?.text || '').trim();
    const changedAfterAnalysis = Boolean(state.reading.analysis) && inputText !== analysisText;
    button.disabled = !state.reading.analysis
      || state.reading.busy
      || Boolean(state.reading.error)
      || changedAfterAnalysis
      || saveState === 'saved'
      || saveState === 'saving';
    if (label) {
      label.textContent = saveState === 'saving'
        ? '正在保存…'
        : changedAfterAnalysis
          ? '请重新分析'
          : saveState === 'saved'
            ? '已保存'
            : saveState === 'local'
              ? '保存到云端'
              : '确认保存';
    }
  }

  async function syncReadingEntryToCloud(entry) {
    if (!entry || !entry.analysis) throw new Error('没有可保存的文章');
    if (entry.cloudId) {
      const saved = await api(`/api/reading-articles/${entry.cloudId}`, {
        method: 'PUT',
        body: { title: entry.title, text: entry.text, analysis: entry.analysis },
      });
      entry.updatedAt = saved.updatedAt || new Date().toISOString();
      entry.analysis = saved.analysis || entry.analysis;
    } else {
      const saved = await api('/api/reading-articles', {
        method: 'POST',
        body: { title: entry.title, text: entry.text, analysis: entry.analysis },
      });
      const oldId = entry.id;
      entry.id = `cloud-${saved.id}`;
      entry.cloudId = Number(saved.id);
      entry.updatedAt = saved.updatedAt || new Date().toISOString();
      entry.analysis = saved.analysis || entry.analysis;
      if (state.reading.activeId === oldId) state.reading.activeId = entry.id;
    }
    state.reading.cloudAvailable = true;
    return entry;
  }

  async function saveCurrentReadingArticle() {
    if (state.reading.busy || !state.reading.analysis) return;
    const analysis = state.reading.analysis;
    const title = String($('#readingTitle')?.value || analysis.title || '').trim() || '未命名文章';
    analysis.title = title;
    state.reading.saveState = 'saving';
    updateReadingSaveButton();
    updateReadingReportStatus();
    try {
      const saved = await api('/api/reading-articles', {
        method: 'POST',
        body: { title, text: analysis.text, analysis },
      });
      const entry = {
        id: `cloud-${saved.id}`,
        cloudId: Number(saved.id),
        title: saved.title || title,
        text: saved.text || analysis.text,
        createdAt: saved.createdAt || new Date().toISOString(),
        updatedAt: saved.updatedAt || new Date().toISOString(),
        analysis: saved.analysis || analysis,
      };
      state.reading.history = state.reading.history.filter((item) =>
        Number(item.cloudId) !== entry.cloudId && String(item.text || '').trim() !== String(entry.text || '').trim()
      );
      state.reading.history.unshift(entry);
      state.reading.activeId = entry.id;
      state.reading.analysis = entry.analysis;
      state.reading.cloudAvailable = true;
      state.reading.cloudLoaded = true;
      state.reading.saveState = 'saved';
      persistReadingHistory();
      updateReadingSaveButton();
      renderReadingReport();
      renderReadingHistory();
      toast('已保存到云端，手机和电脑登录后均可查看', 'success', 4600);
    } catch (error) {
      if (error instanceof AuthError) {
        state.reading.saveState = 'unsaved';
        updateReadingSaveButton();
        updateReadingReportStatus();
        return;
      }
      const localEntry = saveReadingAnalysisToHistory(analysis);
      state.reading.activeId = localEntry.id;
      state.reading.saveState = 'local';
      state.reading.cloudAvailable = false;
      persistReadingHistory();
      updateReadingSaveButton();
      renderReadingReport();
      renderReadingHistory();
      toast('已保存到本机；云端同步接口暂时不可用，请稍后点击「保存到云端」重试', 'warning', 6200);
    }
  }


  function loadReadingHistoryFromStorage() {
    try {
      const raw = JSON.parse(localStorage.getItem(READING_HISTORY_KEY) || '[]');
      state.reading.history = Array.isArray(raw)
        ? raw.filter((entry) => entry && entry.id && entry.analysis && typeof entry.analysis === 'object')
        : [];
    } catch (error) {
      state.reading.history = [];
    }
    state.reading.historyLoaded = true;
  }

  function ensureReadingHistoryLoaded() {
    if (!state.reading.historyLoaded) loadReadingHistoryFromStorage();
    return state.reading.history;
  }

  function persistReadingHistory() {
    let history = state.reading.history.slice(0, READING_HISTORY_LIMIT);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        localStorage.setItem(READING_HISTORY_KEY, JSON.stringify(history));
        state.reading.history = history;
        return true;
      } catch (error) {
        if (history.length <= 1) break;
        history = history.slice(0, -Math.max(1, Math.ceil(history.length / 4)));
      }
    }
    state.reading.history = history;
    return false;
  }

  function saveReadingAnalysisToHistory(analysis) {
    ensureReadingHistoryLoaded();
    const text = String(analysis.text || '').trim();
    const now = new Date().toISOString();
    const existing = state.reading.history.find((entry) => String(entry.text || '').trim() === text);
    const id = existing?.id || `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    const entry = {
      id,
      cloudId: existing?.cloudId || null,
      title: String(analysis.title || '未命名文章').trim() || '未命名文章',
      text,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      analysis,
    };
    if (existing) {
      const index = state.reading.history.indexOf(existing);
      state.reading.history[index] = entry;
    } else {
      state.reading.history.unshift(entry);
    }
    state.reading.activeId = id;
    persistReadingHistory();
    renderReadingHistory();
    return entry;
  }

  function renderReadingHistory() {
    const list = $('#readingHistoryList');
    const count = $('#readingHistoryCount');
    if (!list) return;
    ensureReadingHistoryLoaded();
    const history = state.reading.history;
    if (count) count.textContent = `${history.length} 篇`;
    const retranslateAll = $('#readingRetranslateAllBtn');
    if (retranslateAll) retranslateAll.disabled = history.length === 0 || state.reading.busy;
    updateReadingSaveButton();
    if (!history.length) {
      list.innerHTML = '<div class="reading-history-empty">还没有已保存的文章。完成文章分析后，点击上方「确认保存」，手机和电脑即可同步查看。</div>';
      return;
    }
    list.innerHTML = history.map((entry) => {
      const metrics = entry.analysis?.metrics || {};
      const active = entry.id === state.reading.activeId ? ' active' : '';
      const excerpt = String(entry.text || '').replace(/\s+/g, ' ').slice(0, 150);
      return `<article class="reading-history-item${active}">
        <div class="reading-history-info">
          <h3>${esc(entry.title || '未命名文章')}</h3>
          <p class="reading-history-meta">${esc(formatEssayUpdatedAt(entry.updatedAt) || '刚刚')} · ${Number(metrics.wordCount || 0)} 词 · ${Number(metrics.paragraphCount || 0)} 段 · ${esc(metrics.difficulty || '')} · ${entry.cloudId ? '云端同步' : '仅本机'}</p>
          <p class="reading-history-excerpt">${esc(excerpt)}${String(entry.text || '').length > 150 ? '…' : ''}</p>
        </div>
        <div class="reading-history-actions">
          <button class="text-button" type="button" data-action="reading-open" data-reading-id="${esc(entry.id)}">打开</button>
          <button class="text-button" type="button" data-action="reading-retranslate" data-reading-id="${esc(entry.id)}">重译</button>
          <button class="text-button danger" type="button" data-action="reading-delete" data-reading-id="${esc(entry.id)}">删除</button>
        </div>
      </article>`;
    }).join('');
  }

  function simplifyReadingAnalysis(analysis) {
    if (!analysis) return analysis;
    const copy = JSON.parse(JSON.stringify(analysis));
    if (copy.thesis?.zh) copy.thesis.zh = toSimplifiedChinese(copy.thesis.zh);
    (copy.sectionTheses || []).forEach((item) => { item.zh = toSimplifiedChinese(item.zh || ''); });
    (copy.opinions || []).forEach((item) => { item.zh = toSimplifiedChinese(item.zh || ''); });
    (copy.complex || []).forEach((item) => { item.zh = toSimplifiedChinese(item.zh || ''); });
    (copy.vocabulary || []).forEach((item) => { item.zh = toSimplifiedChinese(item.zh || ''); });
    (copy.paragraphInfo || []).forEach((item) => { item.translation = toSimplifiedChinese(item.translation || ''); });
    copy.translation = (copy.translation || []).map((item) => toSimplifiedChinese(item || ''));
    return copy;
  }

  function openReadingHistoryEntry(id) {
    ensureReadingHistoryLoaded();
    const entry = state.reading.history.find((item) => item.id === id);
    if (!entry) {
      toast('这条历史文章已经不存在', 'warning');
      return;
    }
    const input = $('#readingInput');
    const title = $('#readingTitle');
    if (input) input.value = entry.text || '';
    if (title) title.value = entry.title || '';
    state.reading.analysis = simplifyReadingAnalysis(entry.analysis);
    entry.analysis = state.reading.analysis;
    state.reading.activeId = entry.id;
    state.reading.tab = 'structure';
    state.reading.error = '';
    state.reading.busy = false;
    state.reading.saveState = entry.cloudId ? 'saved' : 'local';
    updateReadingWordCount();
    renderReadingReport();
    renderReadingHistory();
    toast(`已打开历史文章《${entry.title || '未命名文章'}》`, 'success', 3000);
    if (window.innerWidth <= 1220) {
      window.setTimeout(() => $('.reading-report-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
    }
  }

  function requestDeleteReadingHistoryEntry(id) {
    ensureReadingHistoryLoaded();
    const entry = state.reading.history.find((item) => item.id === id);
    if (!entry) return;
    openConfirm({
      title: `确认删除《${entry.title || '未命名文章'}》？`,
      message: entry.cloudId
        ? '删除后会同时移除云端和本机保存的这篇文章及分析结果，其他设备也将无法再查看，且无法恢复。'
        : '删除后这篇保存在本机的文章和分析结果会被移除，无法恢复。',
      confirmLabel: '确认删除',
      action: async () => {
        if (entry.cloudId) {
          try {
            await api(`/api/reading-articles/${entry.cloudId}`, { method: 'DELETE' });
          } catch (error) {
            if (error.status !== 404) throw error;
          }
        }
        state.reading.history = state.reading.history.filter((item) => item.id !== id);
        if (state.reading.activeId === id) {
          state.reading.activeId = null;
          state.reading.saveState = 'unsaved';
        }
        persistReadingHistory();
        renderReadingHistory();
        renderReadingReport();
        toast(entry.cloudId ? '已从云端和本机删除这篇精读文章' : '已删除这篇本机精读文章', 'success');
      },
    });
  }


  async function retranslateReadingAnalysis(analysis) {
    if (!analysis) throw new Error('没有可重新翻译的文章');
    const updated = JSON.parse(JSON.stringify(analysis));
    const items = [
      ...(updated.paragraphs || []),
      updated.thesis?.en,
      ...(updated.sectionTheses || []).map((item) => item.en),
      ...(updated.opinions || []).map((item) => item.en),
      ...(updated.complex || []).map((item) => item.en),
      ...(updated.vocabulary || []).map((item) => item.word),
    ];
    const { results, indexByText } = await readingTranslateMany(items, 3);
    const translated = (value) => results[indexByText.get(String(value || '').trim())] || '';
    (updated.paragraphInfo || []).forEach((item) => { item.translation = translated(item.text); });
    if (updated.thesis) updated.thesis.zh = translated(updated.thesis.en);
    (updated.sectionTheses || []).forEach((item) => { item.zh = translated(item.en); });
    (updated.opinions || []).forEach((item) => { item.zh = translated(item.en); });
    (updated.complex || []).forEach((item) => { item.zh = translated(item.en); });
    (updated.vocabulary || []).forEach((item) => { item.zh = translated(item.word); });
    updated.translation = (updated.paragraphs || []).map((paragraph) => translated(paragraph));
    updated.generatedAt = new Date().toISOString();
    const failed = results.filter((value) => String(value || '').startsWith('翻译暂不可用')).length;
    return { analysis: simplifyReadingAnalysis(updated), failed };
  }

  async function retranslateReadingHistoryEntry(id) {
    ensureReadingHistoryLoaded();
    if (state.reading.busy) {
      toast('当前已有文章正在翻译，请稍候', 'info');
      return;
    }
    const entry = state.reading.history.find((item) => item.id === id);
    if (!entry) {
      toast('这条历史文章已经不存在', 'warning');
      return;
    }
    const input = $('#readingInput');
    const title = $('#readingTitle');
    if (input) input.value = entry.text || '';
    if (title) title.value = entry.title || '';
    state.reading.analysis = entry.analysis;
    state.reading.activeId = entry.id;
    state.reading.tab = 'translation';
    state.reading.error = '';
    updateReadingWordCount();
    setReadingBusy(true, `正在重新翻译《${entry.title || '未命名文章'}》…`);
    renderReadingReport();
    try {
      const result = await retranslateReadingAnalysis(entry.analysis);
      entry.analysis = result.analysis;
      entry.updatedAt = new Date().toISOString();
      state.reading.analysis = result.analysis;
      state.reading.activeId = entry.id;
      state.reading.tab = 'translation';
      state.reading.error = '';
      let cloudFailed = false;
      if (state.reading.cloudAvailable !== false || entry.cloudId) {
        try {
          await syncReadingEntryToCloud(entry);
        } catch (error) {
          cloudFailed = true;
        }
      }
      if (state.reading.activeId === entry.id) {
        state.reading.saveState = cloudFailed ? 'local' : (entry.cloudId ? 'saved' : 'local');
      }
      persistReadingHistory();
      state.reading.busy = false;
      setReadingBusy(false);
      renderReadingHistory();
      const baseMessage = result.failed
        ? `《${entry.title || '未命名文章'}》已重新翻译，但有 ${result.failed} 处暂未成功`
        : `《${entry.title || '未命名文章'}》已重新翻译为简体中文`;
      toast(cloudFailed ? `${baseMessage}；云端同步失败，已保存到本机` : baseMessage, (result.failed || cloudFailed) ? 'warning' : 'success', 4600);
    } catch (error) {
      state.reading.busy = false;
      state.reading.error = error.message || '重新翻译失败，请稍后重试';
      setReadingBusy(false);
      toast(state.reading.error, 'error', 5200);
    }
  }

  async function retranslateCurrentReading() {
    if (state.reading.busy) return;
    if (!state.reading.analysis) {
      toast('还没有可重新翻译的文章', 'info');
      return;
    }
    if (state.reading.activeId && state.reading.history.some((entry) => entry.id === state.reading.activeId)) {
      await retranslateReadingHistoryEntry(state.reading.activeId);
      return;
    }
    setReadingBusy(true, '正在重新翻译当前文章…');
    renderReadingReport();
    try {
      const result = await retranslateReadingAnalysis(state.reading.analysis);
      state.reading.analysis = result.analysis;
      state.reading.saveState = 'unsaved';
      state.reading.busy = false;
      setReadingBusy(false);
      toast(result.failed ? `已重新翻译，但有 ${result.failed} 处暂未成功` : '当前文章已重新翻译为简体中文', result.failed ? 'warning' : 'success', 4200);
    } catch (error) {
      state.reading.busy = false;
      state.reading.error = error.message || '重新翻译失败，请稍后重试';
      setReadingBusy(false);
      toast(state.reading.error, 'error', 5200);
    }
  }

  async function retranslateAllReadingHistory() {
    ensureReadingHistoryLoaded();
    if (state.reading.busy) {
      toast('当前已有文章正在翻译，请稍候', 'info');
      return;
    }
    const entries = [...state.reading.history];
    if (!entries.length) {
      toast('还没有已保存的文章', 'info');
      return;
    }
    state.reading.busy = true;
    state.reading.error = '';
    setReadingBusy(true, `开始重新翻译 ${entries.length} 篇已保存文章…`);
    renderReadingReport();
    let failed = 0;
    let translatedCount = 0;
    let cloudFailed = 0;
    try {
      for (let index = 0; index < entries.length; index += 1) {
        const entry = entries[index];
        const status = $('#readingReportStatus');
        const progressText = $('#readingProgressText');
        if (status) status.textContent = `重译中 ${index + 1}/${entries.length}`;
        if (progressText) progressText.textContent = `正在重新翻译《${entry.title || '未命名文章'}》(${index + 1}/${entries.length})…`;
        try {
          const result = await retranslateReadingAnalysis(entry.analysis);
          entry.analysis = result.analysis;
          entry.updatedAt = new Date().toISOString();
          failed += result.failed;
          translatedCount += 1;
          let entryCloudFailed = false;
          if (state.reading.cloudAvailable !== false || entry.cloudId) {
            try {
              await syncReadingEntryToCloud(entry);
            } catch (error) {
              entryCloudFailed = true;
              cloudFailed += 1;
            }
          }
          if (state.reading.activeId === entry.id) {
            state.reading.saveState = entryCloudFailed ? 'local' : (entry.cloudId ? 'saved' : 'local');
          }
          persistReadingHistory();
          renderReadingHistory();
        } catch (error) {
          failed += 1;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      }
      const activeEntry = state.reading.history.find((entry) => entry.id === state.reading.activeId);
      if (activeEntry) state.reading.analysis = activeEntry.analysis;
      state.reading.busy = false;
      setReadingBusy(false);
      renderReadingHistory();
      const allMessage = failed
        ? `已重译 ${translatedCount} 篇，仍有 ${failed} 处翻译未成功`
        : `已重新翻译全部 ${entries.length} 篇已保存文章`;
      toast(cloudFailed ? `${allMessage}；其中 ${cloudFailed} 篇暂未同步到云端` : allMessage, (failed || cloudFailed) ? 'warning' : 'success', 5200);
    } catch (error) {
      state.reading.busy = false;
      state.reading.error = error.message || '批量重新翻译失败';
      setReadingBusy(false);
      renderReadingHistory();
      toast(state.reading.error, 'error', 5200);
    }
  }


  function updateReadingWordCount() {
    const input = $('#readingInput');
    if (!input) return;
    const text = input.value || '';
    const words = countEnglishWords(text);
    const paragraphs = readingParagraphs(text).length;
    const target = $('#readingWordCount');
    if (target) target.textContent = `${words} 词 · ${paragraphs} 段`;
  }

  function setReadingBusy(busy, message = '') {
    state.reading.busy = busy;
    const button = $('#readingAnalyzeBtn');
    const label = $('#readingAnalyzeBtnText');
    const progress = $('#readingProgress');
    const progressText = $('#readingProgressText');
    if (button) button.disabled = busy;
    if (label) label.textContent = busy ? '正在分析…' : '开始理解文章';
    if (progress) progress.classList.toggle('hidden', !busy);
    if (progressText && message) progressText.textContent = message;
    const retranslateAll = $('#readingRetranslateAllBtn');
    if (retranslateAll) retranslateAll.disabled = busy || !state.reading.history.length;
    updateReadingSaveButton();
    if (!busy) renderReadingReport();
  }

  async function handleReadingAnalyze() {
    if (state.reading.busy) return;
    const text = String($('#readingInput')?.value || '').trim();
    const title = String($('#readingTitle')?.value || '').trim();
    if (countEnglishWords(text) < 25) {
      toast('请先粘贴至少 25 个英文单词的文章', 'error');
      $('#readingInput')?.focus();
      return;
    }
    state.reading.analysis = null;
    state.reading.activeId = null;
    state.reading.saveState = 'unsaved';
    state.reading.error = '';
    setReadingBusy(true, '正在梳理文章结构、提取观点句和复杂句…');
    try {
      const analysis = readingAnalyzeText(title, text);
      const items = [
        ...analysis.paragraphs,
        analysis.thesis?.en,
        ...(analysis.sectionTheses || []).map((item) => item.en),
        ...analysis.opinions.map((item) => item.en),
        ...analysis.complex.map((item) => item.en),
        ...analysis.vocabulary.map((item) => item.word),
      ];
      const { results, indexByText } = await readingTranslateMany(items, 3);
      const translated = (value) => results[indexByText.get(String(value || '').trim())] || '';
      analysis.paragraphInfo.forEach((item) => { item.translation = translated(item.text); });
      if (analysis.thesis) analysis.thesis.zh = translated(analysis.thesis.en);
      (analysis.sectionTheses || []).forEach((item) => { item.zh = translated(item.en); });
      analysis.opinions.forEach((item) => { item.zh = translated(item.en); });
      analysis.complex.forEach((item) => { item.zh = translated(item.en); });
      analysis.vocabulary.forEach((item) => { item.zh = translated(item.word); });
      analysis.translation = analysis.paragraphs.map((paragraph) => translated(paragraph));
      state.reading.analysis = analysis;
      state.reading.tab = 'structure';
      state.reading.error = '';
      state.reading.activeId = null;
      state.reading.saveState = 'unsaved';
      renderReadingReport();
      toast('文章分析完成；请检查结果后点击「确认保存」，保存后才能跨设备同步', 'success', 5200);
    } catch (error) {
      state.reading.error = error.message || '文章分析失败，请稍后重试';
      renderReadingReport();
      toast(state.reading.error, 'warning', 5200);
    } finally {
      setReadingBusy(false);
    }
  }

  function handleReadingClear() {
    const input = $('#readingInput');
    const title = $('#readingTitle');
    if (input) input.value = '';
    if (title) title.value = '';
    state.reading.analysis = null;
    state.reading.busy = false;
    state.reading.tab = 'structure';
    state.reading.error = '';
    state.reading.activeId = null;
    state.reading.saveState = 'unsaved';
    updateReadingWordCount();
    setReadingBusy(false);
    renderReadingReport();
  }

  function readingStructureHtml(analysis) {
    const flow = analysis.paragraphInfo.map((item) => `<span class="reading-flow-chip">${esc(item.role)}</span>`).join('<span class="reading-flow-arrow">→</span>');
    const cards = analysis.paragraphInfo.map((item) => {
      const zh = String(item.translation || '').trim();
      const shortZh = zh.length > 150 ? `${zh.slice(0, 150)}…` : zh;
      return `<article class="reading-paragraph">
        <div class="reading-paragraph-head"><strong>第 ${item.number} 段 · ${esc(item.role)}</strong><span>${item.wordCount} 词</span></div>
        <p class="reading-key-sentence">${esc(item.keySentence)}</p>
        <p class="reading-paragraph-zh">${esc(shortZh || '段落翻译暂不可用')}</p>
      </article>`;
    }).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('spark')}文章结构脉络</p>
      <div class="reading-flow">${flow || '<span class="reading-flow-chip">整体论证</span>'}</div>
      ${cards}
      <div class="reading-copy-row"><button class="btn btn-secondary" type="button" data-action="reading-copy" data-field="structure">${icon('copy')}复制结构脉络</button></div>
    </div>`;
  }

  function readingOpinionCard(item, label, extra = '') {
    return `<article class="reading-sentence-card opinion">
      <div class="reading-card-head"><span class="reading-tag">${esc(label)}</span><span>${esc(extra)}</span></div>
      <p class="reading-sentence-en">${esc(item.en || '')}</p>
      <p class="reading-sentence-zh">${esc(item.zh || '翻译暂不可用')}</p>
    </article>`;
  }

  function readingOpinionsHtml(analysis) {
    const thesis = analysis.thesis;
    const sectionTheses = analysis.sectionTheses || [];
    const extras = analysis.opinions || [];
    if (!thesis && !sectionTheses.length && !extras.length) {
      return '<p class="report-note">没有识别到明显观点句，可以点击“重新分析”再试一次。</p>';
    }
    let html = '';
    if (thesis) {
      html += `<div class="report-block">
        <p class="report-subtitle">${icon('spark')}全文主旨句</p>
        ${readingOpinionCard(thesis, '全文主旨句', `第 ${thesis.paragraph} 段`)}
      </div>`;
    }
    if (sectionTheses.length) {
      const cards = sectionTheses.map((item) => readingOpinionCard(item, `第 ${item.paragraph} 段主旨句`, item.role || '段落主题')).join('');
      html += `<div class="report-block">
        <p class="report-subtitle">${icon('file')}每段主旨句</p>
        ${cards}
      </div>`;
    }
    if (extras.length) {
      const cards = extras.map((item, index) => readingOpinionCard(item, `其他观点句 ${index + 1}`, `第 ${item.paragraph} 段 · ${item.reason || ''}`)).join('');
      html += `<div class="report-block">
        <p class="report-subtitle">${icon('edit')}其他观点句</p>
        ${cards}
      </div>`;
    }
    html += '<div class="reading-copy-row"><button class="btn btn-secondary" type="button" data-action="reading-copy" data-field="opinions">' + icon('copy') + '复制观点句</button></div>';
    return html;
  }

  function readingComplexHtml(analysis) {
    if (!analysis.complex.length) return '<p class="report-note">没有识别到明显复杂句，可以点击“重新分析”再试一次。</p>';
    const cards = analysis.complex.map((item, index) => `<article class="reading-sentence-card complex">
      <div class="reading-card-head"><span class="reading-tag complex">复杂句 ${index + 1} · ${esc(item.type)}</span><span>第 ${item.paragraph} 段 · ${item.wordCount} 词</span></div>
      <p class="reading-sentence-en">${esc(item.en)}</p>
      <p class="reading-sentence-zh">${esc(item.zh || '翻译暂不可用')}</p>
      <p class="reading-structure-hint">${esc(item.hint || '先找主谓宾主干，再处理从句和修饰成分。')}</p>
    </article>`).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('edit')}复杂句拆解（中英对照）</p>
      ${cards}
      <div class="reading-copy-row"><button class="btn btn-secondary" type="button" data-action="reading-copy" data-field="complex">${icon('copy')}复制复杂句</button></div>
    </div>`;
  }

  function readingVocabularyHtml(analysis) {
    if (!analysis.vocabulary.length) return '<p class="report-note">没有提取到重点词汇。</p>';
    const cards = analysis.vocabulary.map((item) => `<article class="reading-vocab-item">
      <div class="reading-vocab-head"><strong>${esc(item.word)}</strong>${item.exam ? '<span class="reading-exam-tag">高频考点词</span>' : ''}</div>
      <span>${esc(item.zh || '翻译暂不可用')}</span>
      <small>文中出现 ${item.count} 次</small>
    </article>`).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('book')}重点词汇 <span class="count-pill">优先包含高频考点词</span></p>
      <div class="reading-vocab-grid">${cards}</div>
      <div class="reading-copy-row"><button class="btn btn-secondary" type="button" data-action="reading-copy" data-field="vocab">${icon('copy')}复制重点词汇</button></div>
    </div>`;
  }

  function readingTranslationHtml(analysis) {
    const paragraphs = analysis.translation.map((item, index) => `<p><strong>第 ${index + 1} 段</strong>　${esc(item || '翻译暂不可用')}</p>`).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('link')}全文中文翻译</p>
      <div class="report-text model-essay-text reading-translation-text">${paragraphs}</div>
      <div class="reading-copy-row">
        <button class="btn btn-primary" type="button" data-action="reading-copy" data-field="translation">${icon('copy')}复制全文翻译</button>
        <button class="btn btn-secondary" type="button" data-action="reading-retranslate-current">${icon('refresh')}重新翻译</button>
      </div>
    </div>`;
  }

  function renderReadingReport() {
    const report = $('#readingReport');
    const status = $('#readingReportStatus');
    if (!report || !status) return;
    updateReadingSaveButton();
    if (state.reading.busy) {
      status.className = 'count-pill';
      status.textContent = '分析中';
      report.innerHTML = '<div class="reading-report-empty"><span class="mini-spinner"></span><h3>正在理解文章</h3><p>正在梳理段落结构、识别观点句和复杂句、提取重点词汇，并生成中文翻译，请稍候。</p></div>';
      return;
    }
    if (state.reading.error) {
      status.className = 'count-pill';
      status.textContent = '分析失败';
      report.innerHTML = `<div class="reading-report-empty"><div class="empty-illustration">${icon('info')}</div><h3>暂时没能完成文章分析</h3><p>${esc(state.reading.error)}</p><div class="heading-actions"><button class="btn btn-primary" type="button" data-action="reading-retry">${icon('refresh')}重新分析</button></div></div>`;
      return;
    }
    const analysis = state.reading.analysis;
    if (!analysis) {
      status.className = 'count-pill';
      status.textContent = '等待分析';
      report.innerHTML = `<div class="reading-report-empty"><div class="empty-illustration">${icon('file')}</div><h3>粘贴文章后开始精读</h3><p>系统会提取观点句、复杂句和重点词汇，分析段落结构与文章脉络，并附中英对照和全文翻译。</p></div>`;
      return;
    }
    status.className = 'count-pill';
    updateReadingReportStatus();
    const tab = state.reading.tab || 'structure';
    const tabs = [
      ['structure', '结构脉络'], ['opinions', '观点句'], ['complex', '复杂句'], ['vocab', '重点词汇'], ['translation', '全文翻译'],
    ];
    let tabHtml = '';
    if (tab === 'opinions') tabHtml = readingOpinionsHtml(analysis);
    else if (tab === 'complex') tabHtml = readingComplexHtml(analysis);
    else if (tab === 'vocab') tabHtml = readingVocabularyHtml(analysis);
    else if (tab === 'translation') tabHtml = readingTranslationHtml(analysis);
    else tabHtml = readingStructureHtml(analysis);
    report.innerHTML = `<div class="reading-summary-grid">
      <article class="reading-kpi"><span>文章词数</span><strong>${analysis.metrics.wordCount}</strong><small>词</small></article>
      <article class="reading-kpi"><span>段落 / 句子</span><strong>${analysis.metrics.paragraphCount} / ${analysis.metrics.sentenceCount}</strong><small>段 / 句</small></article>
      <article class="reading-kpi"><span>平均句长</span><strong>${analysis.metrics.averageSentenceLength}</strong><small>词 / 句</small></article>
      <article class="reading-kpi"><span>阅读难度</span><strong>${esc(analysis.metrics.difficulty)}</strong><small>长篇精读</small></article>
    </div>
    <div class="report-tabs" role="tablist" aria-label="文章分析报告">
      ${tabs.map(([key, label]) => `<button class="report-tab ${tab === key ? 'active' : ''}" type="button" data-action="reading-tab" data-tab="${key}">${label}</button>`).join('')}
    </div>
    <div class="report-tab-panel">${tabHtml}</div>`;
  }

  function readingCopyText(field) {
    const analysis = state.reading.analysis;
    if (!analysis) return '';
    if (field === 'translation') return analysis.translation.map((item, index) => `第 ${index + 1} 段\n${item}`).join('\n\n');
    if (field === 'opinions') {
      const parts = [];
      if (analysis.thesis) parts.push(`【全文主旨句 · 第 ${analysis.thesis.paragraph} 段】\n${analysis.thesis.en}\n${analysis.thesis.zh}`);
      if (analysis.sectionTheses?.length) parts.push('【每段主旨句】\n' + analysis.sectionTheses.map((item) => `第 ${item.paragraph} 段（${item.role}）\n${item.en}\n${item.zh}`).join('\n\n'));
      if (analysis.opinions?.length) parts.push('【其他观点句】\n' + analysis.opinions.map((item, index) => `${index + 1}. ${item.en}\n${item.zh}`).join('\n\n'));
      return parts.join('\n\n');
    }
    if (field === 'complex') return analysis.complex.map((item, index) => `${index + 1}. [${item.type}] ${item.en}\n${item.zh}\n结构提示：${item.hint}`).join('\n\n');
    if (field === 'vocab') return analysis.vocabulary.map((item) => `${item.exam ? '[高频考点词] ' : ''}${item.word}：${item.zh}（出现 ${item.count} 次）`).join('\n');
    return `结构脉络：${analysis.flow}\n\n${analysis.paragraphInfo.map((item) => `第 ${item.number} 段（${item.role}）：${item.keySentence}\n中文概括：${item.translation}`).join('\n\n')}`;
  }

  async function copyReadingReport(field) {
    const text = readingCopyText(field);
    if (!text) {
      toast('还没有可复制的内容', 'warning');
      return;
    }
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch { copied = false; }
    if (!copied) {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.left = '-9999px';
      document.body.appendChild(helper);
      helper.select();
      try { copied = document.execCommand('copy'); } catch { copied = false; }
      helper.remove();
    }
    toast(copied ? '文章分析内容已复制' : '浏览器阻止了复制，请手动选择文本', copied ? 'success' : 'warning');
  }


  async function handleAction(element) {
    const action = element.dataset.action;
    const wordId = element.dataset.wordId ? Number(element.dataset.wordId) : null;
    switch (action) {
      case 'focus-input':
        switchView('today');
        window.setTimeout(() => { $('#wordInput')?.focus(); $('#wordInput')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 60);
        break;
      case 'reload-today':
        await loadTodayWords();
        break;
      case 'reload-library':
        await loadLibrary();
        break;
      case 'reset-filters':
        resetFilters();
        break;
      case 'enrich-all':
        await enrichAllWords();
        break;
      case 'retry-enrich-failed':
        await retryFailedEnrichment();
        break;
      case 'essay-generate-model':
        handleGenerateModelEssay();
        break;
      case 'spelling-hint':
        showSpellingHint();
        break;
      case 'spelling-skip':
        skipSpellingAnswer();
        break;
      case 'spelling-retry':
        retrySpelling();
        break;
      case 'spelling-next':
        nextSpelling();
        break;
      case 'speak':
        await playWordAudio(wordId, element.dataset.audioUrl || '', element);
        break;
      case 'open-word':
        if (wordId) openWordModal(wordId);
        break;
      case 'refresh-word':
        if (wordId) await refreshWordLookup(wordId);
        break;
      case 'save-word':
        await saveModalWord(element);
        break;
      case 'mark-mastered':
        await markWordMastered(element);
        break;
      case 'delete-word':
        if (wordId) requestDeleteWord(wordId);
        break;
      case 'review-reveal':
        revealReview();
        break;
      case 'review-rate':
        await rateReview(element.dataset.rating);
        break;
      case 'review-mode':
        await handleReviewMode(element.dataset.mode);
        break;
      case 'review-retry':
        await loadReviewQueue(state.reviewMode);
        break;
      case 'essay-tab':
        if (state.essays.current) {
          state.essays.reportTab = element.dataset.tab || 'overview';
          const reportCard = $('.essay-report-card');
          const scrollTop = reportCard ? reportCard.scrollTop : 0;
          renderEssayReport(state.essays.current);
          if (reportCard) reportCard.scrollTop = scrollTop;
          if (state.essays.reportTab === 'translation') {
            const content = String($('#essayContent')?.value || state.essays.current.content || '').trim();
            if (content && state.essays.originalTranslationSource !== content && !state.essays.originalTranslationBusy) {
              translateOriginalEssay();
            }
          }
        }
        break;
      case 'open-essay':
        await handleOpenEssay(Number(element.dataset.essayId));
        break;
      case 'copy-essay':
        await handleCopyEssay(element.dataset.field);
        break;
      case 'translate-original-essay':
        await translateOriginalEssay(true);
        break;
      case 'reading-tab':
        state.reading.tab = element.dataset.tab || 'structure';
        renderReadingReport();
        break;
      case 'reading-copy':
        await copyReadingReport(element.dataset.field);
        break;
      case 'reading-retry':
        await handleReadingAnalyze();
        break;
      case 'reading-save':
        await saveCurrentReadingArticle();
        break;
      case 'reading-open':
        openReadingHistoryEntry(element.dataset.readingId);
        break;
      case 'reading-retranslate':
        await retranslateReadingHistoryEntry(element.dataset.readingId);
        break;
      case 'reading-retranslate-current':
        await retranslateCurrentReading();
        break;
      case 'reading-retranslate-all':
        await retranslateAllReadingHistory();
        break;
      case 'reading-delete':
        requestDeleteReadingHistoryEntry(element.dataset.readingId);
        break;
      case 'essay-regrade':
        $('#essayForm').requestSubmit();
        break;
      case 'essay-request-delete':
        requestDeleteEssay();
        break;
      default:
        break;
    }
  }

  function handleDocumentClick(event) {
    if (event.target === $('#wordModal')) {
      closeWordModal();
      return;
    }
    if (event.target === $('#confirmModal')) {
      closeConfirm();
      return;
    }
    const actionElement = event.target.closest('[data-action]');
    if (actionElement && !actionElement.disabled) {
      event.preventDefault();
      Promise.resolve(handleAction(actionElement)).catch((error) => {
        if (!(error instanceof AuthError)) toast(error.message || '操作失败，请稍后重试', 'error');
      });
      return;
    }
    const statusChip = event.target.closest('#statusChips [data-status]');
    if (statusChip) {
      state.filters.status = statusChip.dataset.status;
      $$('#statusChips .filter-chip').forEach((chip) => chip.classList.toggle('active', chip === statusChip));
      loadLibrary();
      return;
    }
    const historyItem = event.target.closest('[data-history-date]');
    if (historyItem) {
      const day = historyItem.dataset.historyDate;
      state.filters.q = '';
      state.filters.status = 'all';
      state.filters.date = day;
      $('#librarySearch').value = '';
      $$('#statusChips .filter-chip').forEach((chip) => chip.classList.toggle('active', chip.dataset.status === 'all'));
      populateDateSelect();
      switchView('library');
      renderHistory();
      return;
    }
    const viewTrigger = event.target.closest('[data-view]');
    if (viewTrigger) {
      if (viewTrigger.tagName === 'A') event.preventDefault();
      switchView(viewTrigger.dataset.view);
    }
  }

  function handleKeydown(event) {
    if (event.key === 'Escape') {
      if (!$('#confirmModal').classList.contains('hidden')) {
        closeConfirm();
      } else if (!$('#wordModal').classList.contains('hidden')) {
        closeWordModal();
      }
      return;
    }
    if (!$('#confirmModal').classList.contains('hidden') || !$('#wordModal').classList.contains('hidden')) return;
    if (!$('#loginScreen').classList.contains('hidden')) return;
    const target = event.target;
    if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
    if (state.currentView !== 'review' || state.reviewLoading || state.reviewBusy) return;
    if (state.reviewIndex >= state.reviewQueue.length) return;
    if (state.reviewMode === 'spelling') {
      if (event.key === 'Enter' && state.spellingChecked) {
        event.preventDefault();
        nextSpelling();
      }
      return;
    }
    if (event.code === 'Space' && !state.reviewRevealed) {
      event.preventDefault();
      revealReview();
    } else if (state.reviewRevealed && ['1', '2', '3', '4'].includes(event.key)) {
      event.preventDefault();
      const map = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' };
      rateReview(map[event.key]);
    }
  }

  function bindEvents() {
    $('#loginForm').addEventListener('submit', handleLogin);
    $('#togglePasswordBtn').addEventListener('click', () => {
      const input = $('#loginPassword');
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      const button = $('#togglePasswordBtn');
      button.innerHTML = icon(showing ? 'eye' : 'eye-off');
      button.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
      button.title = showing ? '显示密码' : '隐藏密码';
      input.focus();
    });

    $('#addWordForm').addEventListener('submit', handleAddSubmit);
    $('#wordInput').addEventListener('input', updateWordCount);
    $('#wordInput').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        $('#addWordForm').requestSubmit();
      }
    });
    $('#setTodayBtn').addEventListener('click', () => {
      $('#entryDate').value = todayString();
      $('#entryDate').focus();
    });

    $('#librarySearch').addEventListener('input', (event) => {
      state.filters.q = event.target.value.trim();
      window.clearTimeout(state.libraryDebounce);
      state.libraryDebounce = window.setTimeout(() => loadLibrary(), 260);
    });
    $('#libraryDate').addEventListener('change', (event) => {
      state.filters.date = event.target.value;
      renderHistory();
      loadLibrary();
    });
    $('#librarySort').addEventListener('change', (event) => {
      state.filters.sort = event.target.value;
      loadLibrary();
    });

    $('#readingInput').addEventListener('input', () => {
      state.reading.activeId = null;
      if (state.reading.analysis) state.reading.saveState = 'unsaved';
      updateReadingWordCount();
      updateReadingSaveButton();
      updateReadingReportStatus();
      renderReadingHistory();
    });
    $('#readingTitle').addEventListener('input', () => {
      state.reading.activeId = null;
      if (state.reading.analysis) state.reading.saveState = 'unsaved';
      updateReadingSaveButton();
      updateReadingReportStatus();
      renderReadingHistory();
    });
    $('#readingInput').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        handleReadingAnalyze();
      }
    });
    $('#readingAnalyzeBtn').addEventListener('click', handleReadingAnalyze);
    $('#readingClearBtn').addEventListener('click', handleReadingClear);

    $('#essayForm').addEventListener('submit', handleEssaySubmit);
    $('#essayTitle').addEventListener('input', handleEssayTitleInput);
    $('#essayContent').addEventListener('input', () => {
      updateEssayWordCount();
      state.essays.originalTranslation = '';
      state.essays.originalTranslationSource = '';
      state.essays.originalTranslationError = '';
      markEssayDirty();
      if (state.essays.current && state.essays.reportTab === 'translation') renderEssayReport(state.essays.current);
    });
    $('#essayContent').addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        $('#essayForm').requestSubmit();
      }
    });
    $('#essayDate').addEventListener('change', handleEssayDateChange);
    $('#essayOnlineCheck').addEventListener('change', markEssayDirty);
    $('#newEssayBtn').addEventListener('click', handleReturnToTodayEssay);
    $('#exportEssaysCsv').addEventListener('click', () => downloadExport('essays'));
    $('#essayDeleteBtn').addEventListener('click', requestDeleteEssay);

    $('#exportCsvBtn').addEventListener('click', () => downloadExport('csv'));
    $('#topExportBtn').addEventListener('click', () => downloadExport('csv'));
    $('#libraryExportCsv').addEventListener('click', () => downloadExport('csv'));
    $('#libraryExportJson').addEventListener('click', () => downloadExport('json'));
    $('#logoutBtn').addEventListener('click', handleLogout);

    $('#modalCloseBtn').addEventListener('click', closeWordModal);
    $('#confirmCancelBtn').addEventListener('click', closeConfirm);
    $('#confirmOkBtn').addEventListener('click', confirmCurrentAction);
    $('#reviewDueBtn').addEventListener('click', () => handleReviewMode('due'));
    $('#reviewAllBtn').addEventListener('click', () => handleReviewMode('all'));
    $('#reviewSpellBtn').addEventListener('click', () => handleReviewMode('spelling'));

    document.addEventListener('submit', (event) => {
      if (event.target?.id === 'spellingForm') handleSpellingSubmit(event);
    });
    document.addEventListener('click', handleDocumentClick);
    document.addEventListener('keydown', handleKeydown);
    window.addEventListener('beforeunload', (event) => {
      if (state.essays.dirty) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }

  init();
})();
