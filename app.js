const STORAGE_KEY = "barber-daily-records-v1";
const AUTHORIZED_PASSWORD = "1234";
const HIDDEN_RESET_PASSWORD = "4851369";
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const state = {
  records: [],
  currentRecordDate: "",
  currentScreen: "home",
  dateWatcherId: null,
  deferredPrompt: null,
};

const el = {
  homeScreen: document.getElementById("homeScreen"),
  recordsScreen: document.getElementById("recordsScreen"),
  currentDayDate: document.getElementById("currentDayDate"),
  customersValue: document.getElementById("customersValue"),
  usdValue: document.getElementById("usdValue"),
  lbpValue: document.getElementById("lbpValue"),
  addCustomerBtn: document.getElementById("addCustomerBtn"),
  openNewDayBtn: document.getElementById("openNewDayBtn"),
  previousDayBtn: document.getElementById("previousDayBtn"),
  editDayBtn: document.getElementById("editDayBtn"),
  closeDayBtn: document.getElementById("closeDayBtn"),
  historyBtn: document.getElementById("historyBtn"),
  backHomeBtn: document.getElementById("backHomeBtn"),
  openDayActions: document.getElementById("openDayActions"),
  closedDayActions: document.getElementById("closedDayActions"),
  daysList: document.getElementById("daysList"),
  monthsList: document.getElementById("monthsList"),
  modalBackdrop: document.getElementById("modalBackdrop"),
  modalTitle: document.getElementById("modalTitle"),
  modalDescription: document.getElementById("modalDescription"),
  modalError: document.getElementById("modalError"),
  modalBody: document.getElementById("modalBody"),
  modalForm: document.getElementById("modalForm"),
  modalCancel: document.getElementById("modalCancel"),
  modalSubmit: document.getElementById("modalSubmit"),
  modalClose: document.getElementById("modalClose"),
  installButton: document.getElementById("installButton"),
};

const integerFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const decimalFormatter = new Intl.NumberFormat("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const timeFormatter = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });

document.addEventListener("DOMContentLoaded", initializeApp);

function initializeApp() {
  syncRecords();
  bindEvents();
  startDateWatcher();
  render();
  registerServiceWorker();
  handleInstallPrompt();
}

function bindEvents() {
  el.addCustomerBtn.addEventListener("click", openAddCustomerModal);
  el.openNewDayBtn.addEventListener("click", openNextDay);
  el.previousDayBtn.addEventListener("click", openPreviousDay);
  el.editDayBtn.addEventListener("click", openEditDayModal);
  el.closeDayBtn.addEventListener("click", openCloseDayModal);
  el.historyBtn.addEventListener("click", () => switchScreen("records"));
  el.backHomeBtn.addEventListener("click", () => switchScreen("home"));
  el.modalCancel.addEventListener("click", closeModal);
  el.modalClose.addEventListener("click", closeModal);
  el.modalBackdrop.addEventListener("click", (event) => {
    if (event.target === el.modalBackdrop) closeModal();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !el.modalBackdrop.classList.contains("hidden")) closeModal();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      syncRecords();
      render();
    }
  });
  window.addEventListener("focus", () => {
    syncRecords();
    render();
  });
}

function syncRecords() {
  let records = normalizeRecords(loadRecords());
  if (!records.length) records = [createDailyRecord(getTodayKey())];
  records = enforceSingleOpenDay(records);
  state.records = records;
  state.currentRecordDate = resolveCurrentRecordDate(records, state.currentRecordDate);
  saveRecords();
}

function loadRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.error("Failed to load records.", error);
    return [];
  }
}

function saveRecords() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.records));
}

function normalizeRecords(rawRecords) {
  const byDate = new Map();
  rawRecords.forEach((record, index) => {
    if (!record || typeof record.date !== "string" || !DATE_PATTERN.test(record.date)) return;
    const createdAt = isValidTimestamp(record.createdAt) ? record.createdAt : new Date().toISOString();
    const updatedAt = isValidTimestamp(record.updatedAt) ? record.updatedAt : createdAt;
    const normalized = {
      id: typeof record.id === "string" && record.id ? record.id : createId(`day-${index}`),
      date: record.date,
      entries: normalizeEntries(record, createdAt),
      isClosed: Boolean(record.isClosed),
      createdAt,
      updatedAt,
    };
    const existing = byDate.get(normalized.date);
    if (!existing || new Date(normalized.updatedAt) >= new Date(existing.updatedAt)) byDate.set(normalized.date, normalized);
  });
  return sortRecords(Array.from(byDate.values()));
}

function normalizeEntries(record, fallbackTimestamp) {
  if (!Array.isArray(record.entries) || record.entries.length === 0) return migrateLegacyEntries(record, fallbackTimestamp);
  return record.entries.map((entry, index) => normalizeEntry(entry, fallbackTimestamp, index)).filter(Boolean).sort(compareEntriesDesc);
}

function normalizeEntry(entry, fallbackTimestamp, index) {
  if (!entry || (entry.currency !== "USD" && entry.currency !== "LBP")) return null;
  return {
    id: typeof entry.id === "string" && entry.id ? entry.id : createId(`entry-${index}`),
    currency: entry.currency,
    amount: entry.currency === "USD" ? roundToTwo(Math.max(0, Number(entry.amount) || 0)) : Math.max(0, Math.round(Number(entry.amount) || 0)),
    createdAt: isValidTimestamp(entry.createdAt) ? entry.createdAt : fallbackTimestamp,
  };
}

function migrateLegacyEntries(record, fallbackTimestamp) {
  const legacyCustomers = Math.max(0, Math.round(Number(record.customersCount) || 0));
  const legacyUsd = Math.max(0, roundToTwo(Number(record.usdTotal) || 0));
  const legacyLbp = Math.max(0, Math.round(Number(record.lbpTotal) || 0));
  const sources = [];
  if (legacyUsd > 0) sources.push({ currency: "USD", units: Math.round(legacyUsd * 100), divisor: 100 });
  if (legacyLbp > 0) sources.push({ currency: "LBP", units: legacyLbp, divisor: 1 });
  const targetCount = Math.max(legacyCustomers, sources.length);
  if (!targetCount) return [];
  if (!sources.length) {
    return Array.from({ length: targetCount }, (_, index) => createMigratedEntry("USD", 0, fallbackTimestamp, index)).sort(compareEntriesDesc);
  }
  const allocations = sources.map((source) => ({ ...source, entryCount: 1 }));
  let remaining = targetCount - allocations.length;
  while (remaining > 0) {
    allocations.reduce((best, current) => ((current.units / current.entryCount) > (best.units / best.entryCount) ? current : best)).entryCount += 1;
    remaining -= 1;
  }
  return allocations.flatMap((allocation) =>
    splitIntegerTotal(allocation.units, allocation.entryCount).map((amountUnits, index) =>
      createMigratedEntry(allocation.currency, allocation.divisor === 100 ? amountUnits / 100 : amountUnits, fallbackTimestamp, index)
    )
  ).sort(compareEntriesDesc);
}

function enforceSingleOpenDay(records) {
  const openRecords = records.filter((record) => !record.isClosed);
  if (openRecords.length <= 1) return records;
  const keepOpenId = sortRecords(openRecords)[0].id;
  return records.map((record) => (!record.isClosed && record.id !== keepOpenId ? { ...record, isClosed: true } : record));
}

function updateRecord(dateKey, mutator) {
  syncRecords();
  const record = findRecord(dateKey);
  if (!record) return false;
  mutator(record);
  record.entries = normalizeEntries(record, record.updatedAt);
  record.updatedAt = new Date().toISOString();
  state.records = enforceSingleOpenDay(normalizeRecords(state.records));
  state.currentRecordDate = dateKey;
  saveRecords();
  render();
  return true;
}

function render() {
  renderHome();
  renderDays();
  renderMonths();
  renderScreenState();
}

function renderHome() {
  const record = getCurrentRecord();
  if (!record) return;
  const summary = getRecordSummary(record);
  const isClosed = record.isClosed;
  el.currentDayDate.textContent = formatDateKey(record.date);
  el.customersValue.textContent = formatInteger(summary.customersCount);
  el.usdValue.textContent = formatUsd(summary.usdTotal);
  el.lbpValue.textContent = formatLbp(summary.lbpTotal);
  el.openDayActions.classList.toggle("hidden", isClosed);
  el.closedDayActions.classList.toggle("hidden", !isClosed);
  el.closeDayBtn.classList.toggle("hidden", isClosed);
  el.previousDayBtn.disabled = !getPreviousClosedRecord(record.date);
}

function renderDays() {
  el.daysList.innerHTML = "";
  const records = sortRecords(state.records);
  if (!records.length) {
    el.daysList.appendChild(createEmptyState("لا توجد أيام محفوظة."));
    return;
  }
  records.forEach((record) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "record-row";
    row.addEventListener("click", () => {
      state.currentRecordDate = record.date;
      switchScreen("home");
      render();
    });
    const summary = getRecordSummary(record);
    row.appendChild(buildHead(formatDateKey(record.date), record.isClosed ? "مغلق" : "مفتوح", "row-date"));
    row.appendChild(buildSummary(`الزبائن ${formatInteger(summary.customersCount)} | USD ${formatUsd(summary.usdTotal)} | LBP ${formatLbp(summary.lbpTotal)}`));
    el.daysList.appendChild(row);
  });
}

function renderMonths() {
  el.monthsList.innerHTML = "";
  const groups = groupRecordsByMonth(state.records);
  if (!groups.length) {
    el.monthsList.appendChild(createEmptyState("لا توجد بيانات شهرية."));
    return;
  }
  groups.forEach((group) => {
    const row = document.createElement("div");
    row.className = "month-row";
    row.appendChild(buildHead(formatMonthKey(group.key), `${formatInteger(group.savedDays)} يوم`, "row-month"));
    row.appendChild(buildSummary(`الزبائن ${formatInteger(group.totalCustomers)} | USD ${formatUsd(group.totalUsd)} | LBP ${formatLbp(group.totalLbp)}`));
    el.monthsList.appendChild(row);
  });
}

function openAddCustomerModal() {
  const record = getCurrentRecord();
  if (!record || record.isClosed) return;
  openFormModal({
    title: "إضافة زبون",
    fields: [
      { id: "currency", label: "العملة", type: "select", options: [{ value: "USD", label: "USD" }, { value: "LBP", label: "LBP" }] },
      { id: "amount", label: "المبلغ", type: "number", inputMode: "decimal", min: "0", step: "0.01", placeholder: "أدخل المبلغ" },
    ],
    submitLabel: "حفظ",
    onSubmit: (values, controls) => {
      const amount = Number(values.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        controls.showError("أدخل مبلغًا صحيحًا أكبر من صفر.");
        return false;
      }
      return updateRecord(record.date, (day) => {
        day.entries = [...day.entries, createEntry(values.currency, amount)];
      }) || (controls.showError("تعذر حفظ العملية."), false);
    },
  });
}

function openEditDayModal() {
  const record = getCurrentRecord();
  if (!record) return;
  prepareModal({ title: "تعديل اليوم", cancelLabel: "إغلاق", showSubmit: false });
  renderEditContent(record.date);
  openModalShell();
}

function renderEditContent(dateKey) {
  const record = findRecord(dateKey);
  const entries = record ? [...record.entries].sort(compareEntriesDesc) : [];
  const lastEntry = entries[0] || null;
  el.modalBody.innerHTML = "";
  el.modalForm.innerHTML = "";
  clearModalError();
  const list = document.createElement("div");
  list.className = "edit-list";
  if (!entries.length) {
    list.appendChild(createEmptyState("لا توجد عمليات لهذا اليوم."));
  } else {
    entries.forEach((entry) => {
      const row = document.createElement("div");
      row.className = "edit-row";
      const main = document.createElement("div");
      main.className = "edit-main";
      const amount = document.createElement("strong");
      amount.className = "edit-amount";
      amount.textContent = formatEntryAmount(entry);
      const meta = document.createElement("span");
      meta.className = "edit-meta";
      meta.textContent = `${entry.currency} | ${formatTime(entry.createdAt)}`;
      main.appendChild(amount);
      main.appendChild(meta);
      row.appendChild(main);
      list.appendChild(row);
    });
  }
  const actions = document.createElement("div");
  actions.className = "edit-actions";
  const deleteBtn = document.createElement("button");
  deleteBtn.type = "button";
  deleteBtn.className = "panel-action";
  deleteBtn.textContent = "حذف آخر عملية";
  deleteBtn.disabled = !lastEntry;
  deleteBtn.addEventListener("click", () => deleteLastOperation(dateKey, lastEntry));
  const editBtn = document.createElement("button");
  editBtn.type = "button";
  editBtn.className = "panel-action";
  editBtn.textContent = "تعديل مبلغ آخر عملية";
  editBtn.disabled = !lastEntry;
  editBtn.addEventListener("click", () => openEditLastAmountModal(dateKey, lastEntry));
  actions.appendChild(deleteBtn);
  actions.appendChild(editBtn);
  el.modalBody.appendChild(list);
  el.modalBody.appendChild(actions);
}

function deleteLastOperation(dateKey, lastEntry) {
  if (!lastEntry || !window.confirm("سيتم حذف آخر عملية. هل تريد المتابعة؟")) return;
  updateRecord(dateKey, (record) => {
    record.entries = record.entries.filter((entry) => entry.id !== lastEntry.id);
  });
  renderEditContent(dateKey);
}

function openEditLastAmountModal(dateKey, lastEntry) {
  openFormModal({
    title: "تعديل مبلغ آخر عملية",
    fields: [
      {
        id: "amount",
        label: "المبلغ",
        type: "number",
        inputMode: "decimal",
        min: "0",
        step: lastEntry.currency === "USD" ? "0.01" : "1",
        value: lastEntry.amount,
      },
    ],
    submitLabel: "حفظ",
    onSubmit: (values, controls) => {
      const amount = Number(values.amount);
      if (!Number.isFinite(amount) || amount <= 0) {
        controls.showError("أدخل مبلغًا صحيحًا أكبر من صفر.");
        return false;
      }
      const updated = updateRecord(dateKey, (record) => {
        record.entries = record.entries.map((entry) =>
          entry.id === lastEntry.id
            ? { ...entry, amount: entry.currency === "USD" ? roundToTwo(amount) : Math.round(amount) }
            : entry
        );
      });
      if (!updated) {
        controls.showError("تعذر تعديل العملية.");
        return false;
      }
      window.setTimeout(() => openEditDayModal(), 0);
      return true;
    },
  });
}

function openCloseDayModal() {
  const record = getCurrentRecord();
  if (!record || record.isClosed) return;
  openPasswordModal("إغلاق اليوم", (password, controls) => {
    if (password === HIDDEN_RESET_PASSWORD) return handleHiddenReset();
    if (password !== AUTHORIZED_PASSWORD) {
      controls.showError("كلمة المرور غير صحيحة.");
      return false;
    }
    return updateRecord(record.date, (day) => {
      day.isClosed = true;
    }) || (controls.showError("تعذر إغلاق اليوم."), false);
  });
}

function openPasswordModal(title, onSubmitPassword) {
  openFormModal({
    title,
    description: "أدخل كلمة المرور.",
    fields: [{ id: "password", label: "كلمة المرور", type: "password", inputMode: "numeric", placeholder: "1234" }],
    submitLabel: "تأكيد",
    onSubmit: (values, controls) => onSubmitPassword(values.password, controls),
  });
}

function handleHiddenReset() {
  if (!window.confirm("سيتم حذف كل البيانات نهائيًا وإعادة التطبيق من البداية. هل أنت متأكد جدًا؟")) return false;
  localStorage.removeItem(STORAGE_KEY);
  state.records = [];
  state.currentRecordDate = "";
  syncRecords();
  render();
  return true;
}

function openNextDay() {
  syncRecords();
  const openRecord = getOpenRecord();
  if (openRecord) {
    state.currentRecordDate = openRecord.date;
    render();
    return;
  }
  const latest = getLatestSavedRecord();
  const nextDate = addDaysToDateKey(latest ? latest.date : getTodayKey(), latest ? 1 : 0);
  const existing = findRecord(nextDate);
  if (existing) {
    state.currentRecordDate = existing.date;
    render();
    return;
  }
  state.records = sortRecords([...state.records, createDailyRecord(nextDate)]);
  state.currentRecordDate = nextDate;
  saveRecords();
  render();
}

function openPreviousDay() {
  const record = getCurrentRecord();
  const previous = record ? getPreviousClosedRecord(record.date) : null;
  if (!previous) return;
  state.currentRecordDate = previous.date;
  render();
}

function openFormModal({ title, description = "", fields, submitLabel, onSubmit }) {
  prepareModal({ title, description, cancelLabel: "إلغاء", submitLabel, showSubmit: true });
  fields.forEach((field) => {
    const wrapper = document.createElement("div");
    wrapper.className = "field";
    const label = document.createElement("label");
    label.htmlFor = field.id;
    label.textContent = field.label;
    const control = field.type === "select" ? document.createElement("select") : document.createElement("input");
    if (field.type === "select") {
      field.options.forEach((option) => {
        const element = document.createElement("option");
        element.value = option.value;
        element.textContent = option.label;
        control.appendChild(element);
      });
    } else {
      control.type = field.type || "text";
      control.inputMode = field.inputMode || "text";
      control.placeholder = field.placeholder || "";
      control.min = field.min || "";
      control.max = field.max || "";
      control.step = field.step || "any";
      control.autocomplete = "off";
      control.value = field.value !== undefined ? String(field.value) : "";
    }
    control.id = field.id;
    control.name = field.id;
    if (field.lang) control.lang = field.lang;
    wrapper.appendChild(label);
    wrapper.appendChild(control);
    el.modalForm.appendChild(wrapper);
  });
  const controls = { showError: showModalError, clearError: clearModalError };
  const submit = () => {
    const values = Object.fromEntries(new FormData(el.modalForm).entries());
    controls.clearError();
    if (onSubmit(values, controls) !== false) closeModal();
  };
  el.modalSubmit.onclick = submit;
  el.modalForm.onsubmit = (event) => {
    event.preventDefault();
    submit();
  };
  openModalShell();
}

function prepareModal({ title, description = "", cancelLabel = "إلغاء", submitLabel = "حفظ", showSubmit = true }) {
  el.modalTitle.textContent = title;
  el.modalDescription.textContent = description;
  el.modalBody.innerHTML = "";
  el.modalForm.innerHTML = "";
  el.modalCancel.textContent = cancelLabel;
  el.modalSubmit.textContent = submitLabel;
  el.modalSubmit.classList.toggle("hidden", !showSubmit);
  el.modalSubmit.onclick = null;
  el.modalForm.onsubmit = null;
  clearModalError();
}

function openModalShell() {
  el.modalBackdrop.classList.remove("hidden");
  el.modalBackdrop.setAttribute("aria-hidden", "false");
  const focusTarget = el.modalForm.querySelector("input, select, button") || el.modalBody.querySelector("button") || el.modalCancel;
  focusTarget.focus();
}

function closeModal() {
  el.modalBackdrop.classList.add("hidden");
  el.modalBackdrop.setAttribute("aria-hidden", "true");
  el.modalBody.innerHTML = "";
  el.modalForm.innerHTML = "";
  el.modalSubmit.onclick = null;
  el.modalForm.onsubmit = null;
  el.modalSubmit.classList.remove("hidden");
  clearModalError();
}

function switchScreen(screen) {
  state.currentScreen = screen;
  renderScreenState();
}

function renderScreenState() {
  el.homeScreen.classList.toggle("active", state.currentScreen === "home");
  el.homeScreen.classList.toggle("hidden", state.currentScreen !== "home");
  el.recordsScreen.classList.toggle("active", state.currentScreen === "records");
  el.recordsScreen.classList.toggle("hidden", state.currentScreen !== "records");
}

function buildHead(primaryText, secondaryText, primaryClass) {
  const head = document.createElement("div");
  head.className = "row-head";
  const primary = document.createElement("span");
  primary.className = primaryClass;
  primary.textContent = primaryText;
  const secondary = document.createElement("span");
  secondary.className = "row-status";
  secondary.textContent = secondaryText;
  head.appendChild(primary);
  head.appendChild(secondary);
  return head;
}

function buildSummary(text) {
  const line = document.createElement("div");
  line.className = "row-summary";
  line.textContent = text;
  return line;
}

function getRecordSummary(record) {
  return record.entries.reduce((summary, entry) => {
    summary.customersCount += 1;
    if (entry.currency === "USD") summary.usdTotal = roundToTwo(summary.usdTotal + entry.amount);
    else summary.lbpTotal += Math.round(entry.amount);
    return summary;
  }, { customersCount: 0, usdTotal: 0, lbpTotal: 0 });
}

function getCurrentRecord() {
  return findRecord(state.currentRecordDate) || state.records[0] || null;
}

function findRecord(dateKey, records = state.records) {
  return records.find((record) => record.date === dateKey) || null;
}

function getOpenRecord(records = state.records) {
  return sortRecords(records.filter((record) => !record.isClosed))[0] || null;
}

function getPreviousClosedRecord(dateKey) {
  return sortRecords(state.records.filter((record) => record.isClosed && record.date < dateKey))[0] || null;
}

function getLatestSavedRecord() {
  return sortRecords(state.records)[0] || null;
}

function resolveCurrentRecordDate(records, preferredDate) {
  if (preferredDate && findRecord(preferredDate, records)) return preferredDate;
  const openRecord = getOpenRecord(records);
  return openRecord ? openRecord.date : records[0].date;
}

function groupRecordsByMonth(records) {
  const map = new Map();
  sortRecords(records).forEach((record) => {
    const key = record.date.slice(0, 7);
    const summary = getRecordSummary(record);
    if (!map.has(key)) map.set(key, { key, savedDays: 0, totalCustomers: 0, totalUsd: 0, totalLbp: 0 });
    const group = map.get(key);
    group.savedDays += 1;
    group.totalCustomers += summary.customersCount;
    group.totalUsd = roundToTwo(group.totalUsd + summary.usdTotal);
    group.totalLbp += summary.lbpTotal;
  });
  return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
}

function startDateWatcher() {
  if (state.dateWatcherId) clearInterval(state.dateWatcherId);
  state.dateWatcherId = window.setInterval(() => {
    syncRecords();
    render();
  }, 60000);
}

function createDailyRecord(dateKey) {
  const now = new Date().toISOString();
  return { id: createId("day"), date: dateKey, entries: [], isClosed: false, createdAt: now, updatedAt: now };
}

function createMigratedEntry(currency, amount, fallbackTimestamp, index) {
  return createEntry(currency, amount, new Date(new Date(fallbackTimestamp).getTime() + index * 60000).toISOString());
}

function createEntry(currency, amount, createdAt = new Date().toISOString()) {
  return { id: createId("entry"), currency, amount: currency === "USD" ? roundToTwo(amount) : Math.round(amount), createdAt };
}

function splitIntegerTotal(totalUnits, parts) {
  const base = Math.floor(totalUnits / parts);
  const remainder = totalUnits % parts;
  return Array.from({ length: parts }, (_, index) => base + (index < remainder ? 1 : 0));
}

function addDaysToDateKey(dateKey, days) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(year, month - 1, day + days);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function sortRecords(records) {
  return [...records].sort((a, b) => b.date.localeCompare(a.date) || compareByUpdatedAtDesc(a, b));
}

function compareByUpdatedAtDesc(a, b) {
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
}

function compareEntriesDesc(a, b) {
  return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
}

function formatDateKey(dateKey) {
  return dateKey.replaceAll("-", "/");
}

function formatMonthKey(monthKey) {
  return monthKey.replace("-", "/");
}

function formatTime(timestamp) {
  return timeFormatter.format(new Date(timestamp));
}

function formatInteger(value) {
  return integerFormatter.format(value);
}

function formatUsd(value) {
  return `$${decimalFormatter.format(value)}`;
}

function formatLbp(value) {
  return `${integerFormatter.format(Math.round(value))} ل.ل`;
}

function formatEntryAmount(entry) {
  return entry.currency === "USD" ? formatUsd(entry.amount) : formatLbp(entry.amount);
}

function roundToTwo(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function showModalError(message) {
  el.modalError.textContent = message;
  el.modalError.classList.remove("hidden");
}

function clearModalError() {
  el.modalError.textContent = "";
  el.modalError.classList.add("hidden");
}

function createEmptyState(message) {
  const wrapper = document.createElement("div");
  wrapper.className = "empty-state";
  wrapper.textContent = message;
  return wrapper;
}

function getTodayKey() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}

function isValidTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(new Date(value).getTime());
}

function createId(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((error) => console.error("Service worker registration failed.", error));
  });
}

function handleInstallPrompt() {
  if (!el.installButton) return;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    state.deferredPrompt = event;
    el.installButton.classList.remove("hidden");
  });
  el.installButton.addEventListener("click", async () => {
    if (!state.deferredPrompt) return;
    state.deferredPrompt.prompt();
    await state.deferredPrompt.userChoice;
    state.deferredPrompt = null;
    el.installButton.classList.add("hidden");
  });
  window.addEventListener("appinstalled", () => {
    state.deferredPrompt = null;
    el.installButton.classList.add("hidden");
  });
}
