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
    state.reading = { analysis: null, busy: false, tab: 'structure', error: '', history: [], activeId: null, historyLoaded: false };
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
    ];
    const essayZh = paragraphsZh.join('\n\n');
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

  async function translateEnglishToChinese(text) {
    const paragraphs = String(text || '').split(/\r?\n+/).map((item) => item.trim()).filter(Boolean);
    if (!paragraphs.length) throw new Error('没有可翻译的英文内容');
    const translatedParagraphs = [];
    for (const paragraph of paragraphs) {
      const chunks = splitTranslationChunks(paragraph, 420);
      const parts = [];
      for (const chunk of chunks) {
        const params = new URLSearchParams({ q: chunk, langpair: 'en|zh-CN' });
        const response = await fetch(`https://api.mymemory.translated.net/get?${params.toString()}`, {
          signal: AbortSignal.timeout(20000),
        });
        if (!response.ok) throw new Error(`翻译服务请求失败（${response.status}）`);
        const data = await response.json();
        const translated = decodeHtmlEntities(String(data?.responseData?.translatedText || '').trim());
        if (!translated || /MYMEMORY WARNING|QUERY LENGTH LIMIT|INVALID/i.test(translated)) {
          throw new Error('在线翻译暂时不可用，请稍后重试');
        }
        parts.push(translated);
        await new Promise((resolve) => window.setTimeout(resolve, 180));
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
      const score = count * 3 + (word.length >= 8 ? 2 : 1) + (READING_ACADEMIC_WORDS.has(word) ? 3 : 0);
      return { word: display, lemma: word, count, score };
    }).sort((a, b) => b.score - a.score || b.count - a.count || b.word.length - a.word.length);
    return ranked.slice(0, 12);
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
      const keySentence = sentences[0] || paragraph.slice(0, 220);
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
    })).filter((entry) => entry.score >= 2);
    let selectedOpinions = opinionCandidates.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, 6);
    if (selectedOpinions.length < 2) {
      const fallback = paragraphInfo.map((item, index) => ({ text: item.keySentence, paragraphIndex: index, localIndex: 0, order: index, score: 1 }));
      const seen = new Set(selectedOpinions.map((item) => item.text));
      for (const item of fallback) {
        if (!seen.has(item.text)) selectedOpinions.push(item);
        if (selectedOpinions.length >= 4) break;
      }
    }
    selectedOpinions = selectedOpinions.sort((a, b) => a.order - b.order).map((item) => ({
      en: item.text,
      paragraph: item.paragraphIndex + 1,
      reason: readingOpinionScore(item.text) >= 4 ? '含明确立场或结论表达' : '含判断、建议或价值评价',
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
    if (!history.length) {
      list.innerHTML = '<div class="reading-history-empty">还没有保存的文章。粘贴文章并完成一次分析后，这里会自动保存历史记录。</div>';
      return;
    }
    list.innerHTML = history.map((entry) => {
      const metrics = entry.analysis?.metrics || {};
      const active = entry.id === state.reading.activeId ? ' active' : '';
      const excerpt = String(entry.text || '').replace(/\s+/g, ' ').slice(0, 150);
      return `<article class="reading-history-item${active}">
        <div class="reading-history-info">
          <h3>${esc(entry.title || '未命名文章')}</h3>
          <p class="reading-history-meta">${esc(formatEssayUpdatedAt(entry.updatedAt) || '刚刚')} · ${Number(metrics.wordCount || 0)} 词 · ${Number(metrics.paragraphCount || 0)} 段 · ${esc(metrics.difficulty || '')}</p>
          <p class="reading-history-excerpt">${esc(excerpt)}${String(entry.text || '').length > 150 ? '…' : ''}</p>
        </div>
        <div class="reading-history-actions">
          <button class="text-button" type="button" data-action="reading-open" data-reading-id="${esc(entry.id)}">打开</button>
          <button class="text-button danger" type="button" data-action="reading-delete" data-reading-id="${esc(entry.id)}">删除</button>
        </div>
      </article>`;
    }).join('');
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
    state.reading.analysis = entry.analysis;
    state.reading.activeId = entry.id;
    state.reading.tab = 'structure';
    state.reading.error = '';
    state.reading.busy = false;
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
      message: '删除后这篇已保存的精读文章和分析结果会从当前浏览器移除，无法恢复。',
      confirmLabel: '确认删除',
      action: async () => {
        state.reading.history = state.reading.history.filter((item) => item.id !== id);
        if (state.reading.activeId === id) state.reading.activeId = null;
        persistReadingHistory();
        renderReadingHistory();
        toast('已删除这篇精读文章', 'success');
      },
    });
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
    setReadingBusy(true, '正在梳理文章结构、提取观点句和复杂句…');
    state.reading.error = '';
    try {
      const analysis = readingAnalyzeText(title, text);
      const items = [
        ...analysis.paragraphs,
        ...analysis.opinions.map((item) => item.en),
        ...analysis.complex.map((item) => item.en),
        ...analysis.vocabulary.map((item) => item.word),
      ];
      const { results, indexByText } = await readingTranslateMany(items, 3);
      const translated = (value) => results[indexByText.get(String(value || '').trim())] || '';
      analysis.paragraphInfo.forEach((item) => { item.translation = translated(item.text); });
      analysis.opinions.forEach((item) => { item.zh = translated(item.en); });
      analysis.complex.forEach((item) => { item.zh = translated(item.en); });
      analysis.vocabulary.forEach((item) => { item.zh = translated(item.word); });
      analysis.translation = analysis.paragraphs.map((paragraph) => translated(paragraph));
      state.reading.analysis = analysis;
      state.reading.tab = 'structure';
      state.reading.error = '';
      saveReadingAnalysisToHistory(analysis);
      renderReadingReport();
      toast('文章分析完成，已生成观点句、复杂句、结构脉络、词汇和翻译', 'success', 4800);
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

  function readingOpinionsHtml(analysis) {
    if (!analysis.opinions.length) return '<p class="report-note">没有识别到明显观点句，可以点击“重新分析”再试一次。</p>';
    const cards = analysis.opinions.map((item, index) => `<article class="reading-sentence-card opinion">
      <div class="reading-card-head"><span class="reading-tag">观点句 ${index + 1} · 第 ${item.paragraph} 段</span><span>${esc(item.reason || '')}</span></div>
      <p class="reading-sentence-en">${esc(item.en)}</p>
      <p class="reading-sentence-zh">${esc(item.zh || '翻译暂不可用')}</p>
    </article>`).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('file')}观点句（中英对照）</p>
      ${cards}
      <div class="reading-copy-row"><button class="btn btn-secondary" type="button" data-action="reading-copy" data-field="opinions">${icon('copy')}复制观点句</button></div>
    </div>`;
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
      <strong>${esc(item.word)}</strong>
      <span>${esc(item.zh || '翻译暂不可用')}</span>
      <small>文中出现 ${item.count} 次</small>
    </article>`).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('book')}重点词汇</p>
      <div class="reading-vocab-grid">${cards}</div>
      <div class="reading-copy-row"><button class="btn btn-secondary" type="button" data-action="reading-copy" data-field="vocab">${icon('copy')}复制重点词汇</button></div>
    </div>`;
  }

  function readingTranslationHtml(analysis) {
    const paragraphs = analysis.translation.map((item, index) => `<p><strong>第 ${index + 1} 段</strong>　${esc(item || '翻译暂不可用')}</p>`).join('');
    return `<div class="report-block">
      <p class="report-subtitle">${icon('link')}全文中文翻译</p>
      <div class="report-text model-essay-text reading-translation-text">${paragraphs}</div>
      <div class="reading-copy-row"><button class="btn btn-primary" type="button" data-action="reading-copy" data-field="translation">${icon('copy')}复制全文翻译</button></div>
    </div>`;
  }

  function renderReadingReport() {
    const report = $('#readingReport');
    const status = $('#readingReportStatus');
    if (!report || !status) return;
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
    status.textContent = `已完成 · ${analysis.metrics.wordCount} 词`;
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
    if (field === 'opinions') return analysis.opinions.map((item, index) => `${index + 1}. ${item.en}\n${item.zh}`).join('\n\n');
    if (field === 'complex') return analysis.complex.map((item, index) => `${index + 1}. [${item.type}] ${item.en}\n${item.zh}\n结构提示：${item.hint}`).join('\n\n');
    if (field === 'vocab') return analysis.vocabulary.map((item) => `${item.word}：${item.zh}（出现 ${item.count} 次）`).join('\n');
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
      case 'reading-open':
        openReadingHistoryEntry(element.dataset.readingId);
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
      updateReadingWordCount();
      renderReadingHistory();
    });
    $('#readingTitle').addEventListener('input', () => {
      state.reading.activeId = null;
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
