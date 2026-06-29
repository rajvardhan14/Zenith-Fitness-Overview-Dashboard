const API_URL = "https://script.google.com/macros/s/AKfycbwVjje6NL54Uj8HghM-seBsHaHkuAdLRO9JZZ1jhYWo10KnnVNHxdW4TVn42xvIPJ5GkA/exec";
const API_ACTIONS = ["dashboardData", "getAllMembers"];

const state = {
  raw: {},
  members: [],
  admissions: [],
  cashbook: [],
  pendingAmounts: [],
  renewals: [],
  renewalsList: [],
  activeView: "dashboard",
  rangeKey: "thisMonth",
  customStart: null,
  customEnd: null,
  charts: {}
};

const rupee = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0
});

const shortDate = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric"
});

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  document.getElementById("apiUrlText").textContent = API_URL;
  if (window.lucide) lucide.createIcons();
  loadData();
});

function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((item) => {
    item.addEventListener("click", () => switchView(item.dataset.view));
  });

  document.getElementById("menuButton").addEventListener("click", () => toggleSidebar(true));
  document.getElementById("mobileBackdrop").addEventListener("click", () => toggleSidebar(false));
  document.getElementById("refreshButton").addEventListener("click", loadData);
  document.getElementById("printButton").addEventListener("click", () => window.print());
  document.getElementById("downloadSummary").addEventListener("click", downloadMonthlySummary);

  document.querySelectorAll(".filter-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      state.rangeKey = chip.dataset.range;
      state.customStart = null;
      state.customEnd = null;
      document.querySelectorAll(".filter-chip").forEach((item) => item.classList.remove("active"));
      chip.classList.add("active");
      renderAll();
    });
  });

  document.getElementById("applyCustom").addEventListener("click", () => {
    const start = parseDate(document.getElementById("customStart").value);
    const end = parseDate(document.getElementById("customEnd").value);
    if (!start || !end || start > end) {
      showStatus("Select a valid custom date range.");
      return;
    }
    state.rangeKey = "custom";
    state.customStart = start;
    state.customEnd = end;
    document.querySelectorAll(".filter-chip").forEach((item) => item.classList.remove("active"));
    renderAll();
  });

  ["memberNameSearch", "memberMobileSearch", "memberPlanFilter", "memberStatusFilter", "memberPaymentFilter"].forEach((id) => {
    document.getElementById(id).addEventListener("input", renderMembers);
  });

  document.querySelectorAll(".export-button").forEach((button) => {
    button.addEventListener("click", () => exportTableToCsv(button.dataset.table));
  });
}

async function loadData() {
  setLoading(true);
  hideStatus();
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 60000);
  try {
    const payload = await fetchDashboardPayload(controller.signal);
    state.raw = unwrapPayload(payload);
    normalizeData();
    populatePlanFilter();
    renderAll();
    document.getElementById("lastRefreshText").textContent = new Date().toLocaleString("en-IN");
    document.getElementById("recordCountText").textContent = String(state.members.length + state.cashbook.length + state.pendingAmounts.length + state.renewals.length);
  } catch (error) {
    console.error(error);
    showStatus(`Unable to load Google Sheets data. ${error.message || "Check the Apps Script deployment access, CORS permissions, and JSON response format."}`);
    normalizeData();
    renderAll();
  } finally {
    window.clearTimeout(timeoutId);
    setLoading(false);
  }
}

async function fetchDashboardPayload(signal) {
  const errors = [];

  for (const action of API_ACTIONS) {
    try {
      const response = await fetch(getApiUrl(action), { cache: "no-store", signal });
      if (!response.ok) throw new Error(`API returned ${response.status}`);

      const payload = await response.json();
      if (payload && payload.success === false) throw new Error(payload.message || "API returned success:false");

      if (action !== API_ACTIONS[0]) {
        showStatus(`Using limited data from ${action}. Deploy dashboardData in Apps Script to enable full revenue, cashbook, payment, and pending reports.`);
      }

      return payload;
    } catch (error) {
      errors.push(`${action}: ${error.message}`);
    }
  }

  throw new Error(errors.join(" | "));
}

function getApiUrl(action) {
  if (!action) return API_URL;
  const url = new URL(API_URL);
  url.searchParams.set("action", action);
  return url.toString();
}

function unwrapPayload(payload) {
  if (!payload) return {};
  if (payload.data && typeof payload.data === "object") return payload.data;
  if (payload.sheets && typeof payload.sheets === "object") return payload.sheets;
  if (payload.result && typeof payload.result === "object") return payload.result;
  if (payload.records && Array.isArray(payload.records)) return { members: payload.records };
  if (Array.isArray(payload)) return { members: payload };
  return payload;
}

function normalizeData() {
  const raw = state.raw || {};
  const admissionSheets = ["1 Month", "3 Months", "6 Months", "1 Year"];
  const renewalSheets = ["Renewals 1M", "Renewals 3M", "Renewals 6M", "Renewals 1Y", "Renewals List", "Renewals List History"];

  const members = [
    ...asArray(raw.members),
    ...admissionSheets.flatMap((sheetName) => asArray(raw[sheetName]).map((row) => ({ ...row, planType: row.planType || row.Plan || row["Plan Type"] || sheetName })))
  ];

  const renewals = [
    ...asArray(raw.renewals),
    ...renewalSheets.flatMap((sheetName) => asArray(raw[sheetName]).map((row) => ({ ...row, planType: row.planType || row.Plan || row["Plan Type"] || sheetName.replace("Renewals ", "") })))
  ];

  const normalizedMembers = members.map(normalizeMember);
  const normalizedRenewals = renewals.map(normalizeRenewal);

  state.admissions = normalizedMembers;
  state.members = buildLatestMemberships(normalizedMembers, normalizedRenewals);
  state.cashbook = [...asArray(raw.cashbook), ...asArray(raw["Daily Cashbook"])].map(normalizeTransaction);
  state.pendingAmounts = [...asArray(raw.pendingAmounts), ...asArray(raw["Pending Amounts"])].map(normalizePending);
  state.renewals = normalizedRenewals;
  state.renewalsList = [...asArray(raw.renewalsList), ...asArray(raw["Renewals List"])].map(normalizeRenewalDue).filter((row) => row.admissionId && row.endDate);
}

function normalizeMember(row) {
  const finalAmount = toNumber(pick(row, ["finalAmount", "Final Amount", "Amount", "Total Amount", "Fees"]));
  const paidRaw = pick(row, ["amountPaid", "Amount Paid", "Paid", "Received"]);
  const pendingRaw = pick(row, ["pendingAmount", "Pending Amount", "Balance"]);
  const paidAmount = toNumber(paidRaw);
  const pending = pendingRaw !== "" ? toNumber(pendingRaw) : (paidRaw !== "" ? Math.max(finalAmount - paidAmount, 0) : 0);
  const startDate = parseDate(pick(row, ["startDate", "Start Date", "Admission Date", "Date"]));
  const endDate = parseDate(pick(row, ["endDate", "End Date", "Expiry Date", "Valid Till"]));

  return {
    admissionId: text(pick(row, ["admissionId", "Admission ID", "ID", "Member ID"])),
    name: text(pick(row, ["name", "Name", "Member Name"])),
    mobile: cleanMobile(pick(row, ["mobile", "Mobile", "Phone", "Contact"])),
    gender: text(pick(row, ["gender", "Gender"])),
    age: text(pick(row, ["age", "Age"])),
    planType: normalizePlan(text(pick(row, ["planType", "Plan Type", "Plan", "Package"]))),
    startDate,
    endDate,
    finalAmount,
    paidAmount,
    pendingAmount: pending,
    paymentMode: text(pick(row, ["paymentMode", "modeOfPayment", "Payment Mode", "Mode Of Payment", "Mode"])),
    paymentStatus: normalizePaymentStatus(pick(row, ["paymentStatus", "Payment Status", "Status"]), pending),
    status: endDate && endOfDay(endDate) >= today() ? "Active" : "Expired",
    raw: row
  };
}

function normalizeTransaction(row) {
  const amount = toNumber(pick(row, ["amountPaid", "Amount Paid", "Amount", "Paid", "Received"]));
  return {
    date: parseDate(pick(row, ["date", "Date", "Transaction Date"])),
    time: text(pick(row, ["time", "Time"])),
    memberName: text(pick(row, ["memberName", "Member Name", "Name"])),
    mobile: cleanMobile(pick(row, ["mobile", "Mobile", "Phone"])),
    transactionType: text(pick(row, ["transactionType", "Transaction Type", "Type", "Category", "admissionRenewalOther", "Admission / Renewal / Other", "Admission/Renewal/Other", "Entry Type", "source", "Source"])),
    amount,
    paymentMode: text(pick(row, ["paymentMode", "modeOfPayment", "Payment Mode", "Mode Of Payment", "Mode"])),
    source: text(pick(row, ["source", "Source", "Entry Type"])),
    raw: row
  };
}

function normalizePending(row) {
  const member = normalizeMember(row);
  return {
    ...member,
    dueDate: parseDate(pick(row, ["dueDate", "Due Date"])),
    reminderStatus: text(pick(row, ["reminderStatus", "Reminder Sent", "Reminder Status"])) || "Not sent"
  };
}

function normalizeRenewal(row) {
  const date = parseDate(pick(row, ["date", "Date", "renewalDate", "Renewal Date", "paymentDate", "Payment Date", "startDate", "Start Date"]));
  const endDate = parseDate(pick(row, ["endDate", "End Date", "Expiry Date"]));
  return {
    admissionId: text(pick(row, ["admissionId", "Admission ID", "ID", "Member ID"])),
    date,
    endDate,
    name: text(pick(row, ["name", "Name", "Member Name"])),
    mobile: cleanMobile(pick(row, ["mobile", "Mobile", "Phone"])),
    planType: normalizePlan(text(pick(row, ["planType", "Plan Type", "Plan", "Package"]))),
    startDate: parseDate(pick(row, ["startDate", "Start Date", "Renewal Date", "Date"])) || date,
    finalAmount: toNumber(pick(row, ["finalAmount", "Final Amount", "amount", "Amount"])),
    amountPaid: toNumber(pick(row, ["amountPaid", "Amount Paid", "Paid"])),
    pendingAmount: toNumber(pick(row, ["pendingAmount", "Pending Amount", "Balance"])),
    amount: toNumber(pick(row, ["amount", "Amount", "Amount Paid", "Paid"])),
    paymentMode: text(pick(row, ["paymentMode", "modeOfPayment", "Payment Mode", "Mode Of Payment", "Mode"])),
    status: text(pick(row, ["status", "Status", "Renewal Status"])) || "Renewed",
    raw: row
  };
}

function normalizeRenewalDue(row) {
  return {
    admissionId: text(pick(row, ["admissionId", "Admission ID", "ID", "Member ID"])),
    name: text(pick(row, ["name", "Name", "Member Name"])),
    mobile: cleanMobile(pick(row, ["mobile", "Mobile", "Phone"])),
    endDate: parseDate(pick(row, ["endDate", "End Date", "dueDate", "Due Date", "Expiry Date"])),
    reminderStatus: text(pick(row, ["reminderStatus", "Reminder Status", "renewalReminderStatus", "Renewal Reminder Status"])) || "",
    feedbackStatus: text(pick(row, ["feedbackMessageStatus", "Feedback Message Status"])) || "",
    raw: row
  };
}

function buildLatestMemberships(members, renewals) {
  const latest = new Map();

  members.forEach((member) => upsertLatestMembership(latest, member));
  renewals.forEach((renewal) => {
    upsertLatestMembership(latest, {
      ...renewal,
      finalAmount: renewal.finalAmount || renewal.amount,
      paymentStatus: renewal.status || "",
      status: renewal.endDate && endOfDay(renewal.endDate) >= today() ? "Active" : "Expired"
    });
  });

  return [...latest.values()].map((member) => ({
    ...member,
    status: member.endDate && endOfDay(member.endDate) >= today() ? "Active" : "Expired"
  }));
}

function upsertLatestMembership(latest, member) {
  const key = member.admissionId || member.mobile || `${member.name}-${fmtDate(member.endDate)}`;
  if (!key || !member.endDate) return;

  const existing = latest.get(key);
  if (!existing || member.endDate > existing.endDate) {
    latest.set(key, member);
  }
}

function renderAll() {
  renderPeriodLabel();
  renderDashboard();
  renderMembers();
  renderAdmissions();
  renderRenewals();
  renderRevenue();
  renderCashbook();
  renderPending();
  renderExpiry();
  renderReports();
  if (window.lucide) lucide.createIcons();
}

function renderDashboard() {
  const period = getPeriod();
  const activeMembers = state.members.filter((member) => member.status === "Active");
  const renewalStats = getRenewalStats(period);
  const transactions = filteredTransactions(period);
  const admissionRevenue = periodAdmissionRevenue(period);
  const renewalRevenue = periodRenewalRevenue(period);
  const todayRevenue = state.cashbook.filter((entry) => sameDay(entry.date, today())).reduce((sum, entry) => sum + entry.amount, 0);
  const pendingTotal = sumBy(state.pendingAmounts, "pendingAmount");
  const expiringSoon = activeMembers.filter((member) => daysBetween(today(), member.endDate) >= 0 && daysBetween(today(), member.endDate) <= 7).length;

  renderCards("dashboardCards", [
    ["Total active members", activeMembers.length, "users"],
    ["Today's revenue", rupee.format(todayRevenue), "calendar-days"],
    ["Monthly revenue", rupee.format(monthRevenue(new Date())), "bar-chart-3"],
    ["Revenue from new admissions", rupee.format(admissionRevenue), "user-plus"],
    ["Revenue from renewals", rupee.format(renewalRevenue), "refresh-cw"],
    ["Cash collection", rupee.format(sumBy(transactions.filter(isCash), "amount")), "banknote"],
    ["Online/UPI collection", rupee.format(sumBy(transactions.filter(isOnline), "amount")), "smartphone"],
    ["New admissions this month", state.admissions.filter((m) => inThisMonth(m.startDate)).length, "user-plus"],
    ["Renewals this month", state.renewals.filter((r) => inThisMonth(r.date)).length, "refresh-cw"],
    ["Pending amount", rupee.format(pendingTotal), "wallet-cards"],
    ["Expiring members", expiringSoon, "calendar-clock"],
    ["Renewal percentage", `${renewalStats.percentage}%`, "activity"]
  ]);

  createChart("dashboardRevenueChart", "bar", monthlyRevenueData(), "Revenue", ["#127c62"]);
  createChart("dashboardCollectionChart", "doughnut", splitCollectionData(transactions), "Collection", ["#127c62", "#e26d3f", "#c4912f"]);
}

function renderRevenue() {
  const period = getPeriod();
  const transactions = filteredTransactions(period);
  const admissionRevenue = sumBy(transactions.filter(isAdmissionTransaction), "amount");
  const renewalRevenue = sumBy(transactions.filter(isRenewalTransaction), "amount");
  const todayTotal = sumBy(state.cashbook.filter((entry) => sameDay(entry.date, today())), "amount");
  const weekTotal = sumBy(state.cashbook.filter((entry) => inPeriod(entry.date, getNamedPeriod("thisWeek"))), "amount");

  renderCards("revenueCards", [
    ["Day-wise revenue", rupee.format(todayTotal), "calendar-days"],
    ["Week-wise revenue", rupee.format(weekTotal), "calendar-range"],
    ["Month-wise revenue", rupee.format(monthRevenue(new Date())), "bar-chart-3"],
    ["Cash collection", rupee.format(sumBy(transactions.filter(isCash), "amount")), "banknote"],
    ["Online collection", rupee.format(sumBy(transactions.filter(isOnline), "amount")), "smartphone"],
    ["Admission revenue", rupee.format(admissionRevenue), "user-plus"],
    ["Renewal revenue", rupee.format(renewalRevenue), "refresh-cw"],
    ["Selected period total", rupee.format(sumBy(transactions, "amount")), "indian-rupee"]
  ]);

  createChart("revenueMonthChart", "bar", monthlyRevenueData(), "Revenue", ["#127c62"]);
  createChart("revenueDailyChart", "line", dailyRevenueData(transactions), "Daily Revenue", ["#e26d3f"]);
  createChart("cashOnlineChart", "doughnut", splitCollectionData(transactions), "Collection", ["#127c62", "#e26d3f", "#c4912f"]);
  createChart("admissionRenewalChart", "doughnut", {
    labels: ["Admission", "Renewal", "Other"],
    values: [admissionRevenue, renewalRevenue, Math.max(sumBy(transactions, "amount") - admissionRevenue - renewalRevenue, 0)]
  }, "Revenue", ["#127c62", "#e26d3f", "#c4912f"]);
}

function renderAdmissions() {
  const period = getPeriod();
  const periodAdmissions = state.admissions.filter((member) => inPeriod(member.startDate, period));
  const ageBands = countAgeBands(periodAdmissions);

  renderCards("admissionCards", [
    ["New admissions today", state.admissions.filter((m) => sameDay(m.startDate, today())).length, "calendar-days"],
    ["New admissions this week", state.admissions.filter((m) => inPeriod(m.startDate, getNamedPeriod("thisWeek"))).length, "calendar-range"],
    ["New admissions this month", state.admissions.filter((m) => inThisMonth(m.startDate)).length, "user-plus"],
    ["Month-wise admissions", periodAdmissions.length, "bar-chart-3"],
    ["1 Month plan", countPlan(periodAdmissions, "1 Month"), "badge-check"],
    ["3 Months plan", countPlan(periodAdmissions, "3 Months"), "badge-check"],
    ["6 Months plan", countPlan(periodAdmissions, "6 Months"), "badge-check"],
    ["1 Year plan", countPlan(periodAdmissions, "1 Year"), "badge-check"],
    ["Female admissions", periodAdmissions.filter((m) => contains(m.gender, ["female", "f"])).length, "venus"],
    ["Male admissions", periodAdmissions.filter((m) => contains(m.gender, ["male", "m"])).length, "mars"],
    ["Age under 25", ageBands.under25, "activity"],
    ["Age 25 plus", ageBands.over25, "activity"]
  ]);

  createChart("admissionsMonthChart", "bar", monthlyCountData(state.admissions, "startDate"), "Admissions", ["#127c62"]);
  createChart("admissionsPlanChart", "bar", countByData(periodAdmissions, "planType"), "Admissions", ["#e26d3f"]);
}

function renderRenewals() {
  const period = getPeriod();
  const renewals = state.renewals.filter((renewal) => inPeriod(renewal.date, period));
  const renewalStats = getRenewalStats(period);

  renderCards("renewalCards", [
    ["Total renewals", renewals.length, "refresh-cw"],
    ["Renewal percentage", `${renewalStats.percentage}%`, "activity"],
    ["Month-wise renewals", state.renewals.filter((r) => inThisMonth(r.date)).length, "bar-chart-3"],
    ["Total clients for renewal", renewalStats.totalDue, "calendar-x"],
    ["Renewed clients", renewalStats.renewed, "badge-check"],
    ["Not renewed clients", renewalStats.notRenewed, "user-x"],
    ["1M renewals", countPlan(renewals, "1 Month"), "badge-check"],
    ["3M renewals", countPlan(renewals, "3 Months"), "badge-check"],
    ["6M renewals", countPlan(renewals, "6 Months"), "badge-check"],
    ["1Y renewals", countPlan(renewals, "1 Year"), "badge-check"]
  ]);

  createChart("renewalsMonthChart", "bar", monthlyCountData(state.renewals, "date"), "Renewals", ["#127c62"]);
  createChart("renewalPercentChart", "doughnut", { labels: ["Renewed", "Not renewed"], values: [renewalStats.renewed, renewalStats.notRenewed] }, "Members", ["#127c62", "#e26d3f"]);
}

function renderMembers() {
  const nameSearch = document.getElementById("memberNameSearch").value.trim().toLowerCase();
  const mobileSearch = document.getElementById("memberMobileSearch").value.trim();
  const plan = document.getElementById("memberPlanFilter").value;
  const status = document.getElementById("memberStatusFilter").value;
  const payment = document.getElementById("memberPaymentFilter").value;

  const rows = state.members.filter((member) => {
    if (nameSearch && !member.name.toLowerCase().includes(nameSearch)) return false;
    if (mobileSearch && !member.mobile.includes(mobileSearch)) return false;
    if (plan && member.planType !== plan) return false;
    if (status && member.status !== status) return false;
    if (payment && member.paymentStatus !== payment) return false;
    return true;
  });

  renderTable("membersTable", ["Admission ID", "Name", "Mobile", "Gender", "Age", "Plan type", "Start date", "End date", "Final amount", "Amount paid", "Pending amount", "Payment status", "Status"], rows.map((m) => [
    m.admissionId, m.name, m.mobile, m.gender, m.age, m.planType, fmtDate(m.startDate), fmtDate(m.endDate),
    rupee.format(m.finalAmount), rupee.format(m.paidAmount), rupee.format(m.pendingAmount), badge(m.paymentStatus, m.pendingAmount > 0 ? "warning" : "success"), badge(m.status, m.status === "Active" ? "success" : "danger")
  ]));
}

function getRenewalStats(period) {
  const window = getRenewalMonthToDateWindow(period);
  const dueNotRenewedKeys = new Set(
    state.renewalsList
      .filter((member) => inPeriod(member.endDate, window))
      .map(clientRenewalKey)
      .filter(Boolean)
  );
  const renewedKeys = new Set(
    state.renewals
      .filter((renewal) => inPeriod(renewal.date, window))
      .map(clientRenewalKey)
      .filter(Boolean)
  );
  const totalKeys = new Set([...dueNotRenewedKeys, ...renewedKeys]);

  const totalDue = totalKeys.size;
  const renewed = renewedKeys.size;

  return {
    start: window.start,
    end: window.end,
    totalDue,
    renewed,
    notRenewed: dueNotRenewedKeys.size,
    percentage: totalDue ? Math.round((renewed / totalDue) * 100) : 0
  };
}

function getRenewalMonthToDateWindow(period) {
  const start = new Date(period.start.getFullYear(), period.start.getMonth(), 1);
  const monthEnd = endOfDay(new Date(period.start.getFullYear(), period.start.getMonth() + 1, 0));
  const selectedEnd = period.end < monthEnd ? period.end : monthEnd;
  const end = selectedEnd > today() ? endOfDay(today()) : selectedEnd;

  return { start, end };
}

function clientRenewalKey(record) {
  return record.admissionId || record.mobile || "";
}

function renderCashbook() {
  const rows = filteredTransactions(getPeriod());
  renderCards("cashbookCards", [
    ["Total cash", rupee.format(sumBy(rows.filter(isCash), "amount")), "banknote"],
    ["Total online", rupee.format(sumBy(rows.filter(isOnline), "amount")), "smartphone"],
    ["Total amount", rupee.format(sumBy(rows, "amount")), "indian-rupee"],
    ["Transactions", rows.length, "receipt"]
  ]);

  renderTable("cashbookTable", ["Date", "Time", "Member name", "Mobile", "Transaction type", "Amount paid", "Payment mode", "Cash / UPI / Online", "Admission / Renewal / Other"], rows.map((r) => [
    fmtDate(r.date), r.time, r.memberName, r.mobile, r.transactionType, rupee.format(r.amount), r.paymentMode, collectionLabel(r), transactionLabel(r)
  ]));
}

function renderPending() {
  const rows = state.pendingAmounts;
  renderCards("pendingCards", [
    ["Total pending amount", rupee.format(sumBy(rows, "pendingAmount")), "wallet-cards"],
    ["Pending members", rows.length, "users"],
    ["Reminders sent", rows.filter((r) => contains(r.reminderStatus, ["sent", "yes"])).length, "send"],
    ["High pending", rows.filter((r) => r.pendingAmount >= 5000).length, "badge-alert"]
  ]);

  renderTable("pendingTable", ["Member name", "Mobile", "Pending amount", "Plan", "Due date", "Reminder sent", "WhatsApp"], rows.map((r) => [
    r.name, r.mobile, rupee.format(r.pendingAmount), r.planType, fmtDate(r.dueDate || r.endDate), r.reminderStatus || "Not sent", whatsappLink(r.mobile, `Hi ${r.name || "there"}, this is a reminder from Zenith Fitness about your pending amount of ${rupee.format(r.pendingAmount)}.`)
  ]));
}

function renderExpiry() {
  const rows = state.members
    .filter((member) => member.endDate)
    .map((member) => ({ ...member, daysLeft: daysBetween(today(), member.endDate) }))
    .filter((member) => member.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft);

  renderCards("expiryCards", [
    ["Expiring in next 7 days", rows.filter((r) => r.daysLeft >= 0 && r.daysLeft <= 7).length, "calendar-clock"],
    ["Expiring in next 3 days", rows.filter((r) => r.daysLeft >= 0 && r.daysLeft <= 3).length, "bell"],
    ["Expired today", rows.filter((r) => r.daysLeft === 0).length, "calendar-days"],
    ["Already expired", rows.filter((r) => r.daysLeft < 0).length, "calendar-x"],
    ["Renewal reminders", rows.filter((r) => contains(r.raw?.["Renewal Reminder Status"] || "", ["sent", "yes"])).length, "send"],
    ["Feedback messages", rows.filter((r) => contains(r.raw?.["Feedback Message Status"] || "", ["sent", "yes"])).length, "message-square"]
  ]);

  renderTable("expiryTable", ["Name", "Mobile", "Plan", "End date", "Expiry status", "Renewal reminder", "Feedback status", "WhatsApp"], rows.map((r) => [
    r.name, r.mobile, r.planType, fmtDate(r.endDate), expiryLabel(r.daysLeft), text(r.raw?.["Renewal Reminder Status"]) || "Not sent", text(r.raw?.["Feedback Message Status"]) || "Not sent", whatsappLink(r.mobile, `Hi ${r.name || "there"}, your Zenith Fitness membership ${r.daysLeft < 0 ? "has expired" : "is nearing expiry"}. Reply to renew your plan.`)
  ]));
}

function renderReports() {
  const period = getPeriod();
  const transactions = filteredTransactions(period);
  const admissions = state.members.filter((m) => inPeriod(m.startDate, period));
  const renewals = state.renewals.filter((r) => inPeriod(r.date, period));
  const rows = [
    ["Total revenue", rupee.format(sumBy(transactions, "amount"))],
    ["Cash collection", rupee.format(sumBy(transactions.filter(isCash), "amount"))],
    ["Online collection", rupee.format(sumBy(transactions.filter(isOnline), "amount"))],
    ["New admissions", admissions.length],
    ["Renewals", renewals.length],
    ["Pending amount", rupee.format(sumBy(state.pendingAmounts, "pendingAmount"))],
    ["Active members", state.members.filter((m) => m.status === "Active").length],
    ["Expired members", state.members.filter((m) => m.status === "Expired").length]
  ];
  renderCards("reportsCards", rows.slice(0, 4).map(([label, value]) => [label, value, "file-spreadsheet"]));
  renderTable("reportsTable", ["Metric", "Value"], rows);
}

function renderCards(containerId, cards) {
  const container = document.getElementById(containerId);
  container.innerHTML = cards.map(([label, value, icon]) => `
    <article class="metric-card">
      <div class="metric-top"><span class="metric-icon"><i data-lucide="${icon}"></i></span></div>
      <p class="metric-label">${escapeHtml(label)}</p>
      <p class="metric-value">${escapeHtml(String(value))}</p>
    </article>
  `).join("");
}

function renderTable(tableId, headers, rows) {
  const table = document.getElementById(tableId);
  table.innerHTML = `
    <thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead>
    <tbody>${rows.length ? rows.map((row) => `<tr>${row.map((cell) => `<td>${cell == null ? "" : cell}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${headers.length}">No records found</td></tr>`}</tbody>
  `;
}

function createChart(canvasId, type, data, label, colors) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !window.Chart) return;
  if (state.charts[canvasId]) state.charts[canvasId].destroy();

  state.charts[canvasId] = new Chart(canvas, {
    type,
    data: {
      labels: data.labels,
      datasets: [{
        label,
        data: data.values,
        borderColor: colors[0],
        backgroundColor: type === "line" ? "rgba(226, 109, 63, 0.12)" : colors,
        borderWidth: 2,
        tension: 0.35,
        fill: type === "line"
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: type === "doughnut" } },
      scales: type === "doughnut" ? {} : { y: { beginAtZero: true, ticks: { precision: 0 } } }
    }
  });
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === viewName));
  document.querySelectorAll(".view").forEach((view) => view.classList.remove("active"));
  document.getElementById(`${viewName}View`).classList.add("active");
  toggleSidebar(false);
}

function getPeriod() {
  if (state.rangeKey === "custom") return { start: startOfDay(state.customStart), end: endOfDay(state.customEnd), label: `${fmtDate(state.customStart)} to ${fmtDate(state.customEnd)}` };
  return getNamedPeriod(state.rangeKey);
}

function getNamedPeriod(key) {
  const now = new Date();
  const current = startOfDay(now);
  const day = current.getDay();
  const mondayOffset = day === 0 ? -6 : 1 - day;
  const thisWeekStart = addDays(current, mondayOffset);

  const periods = {
    today: { start: current, end: endOfDay(current), label: "Today" },
    yesterday: { start: addDays(current, -1), end: endOfDay(addDays(current, -1)), label: "Yesterday" },
    thisWeek: { start: thisWeekStart, end: endOfDay(addDays(thisWeekStart, 6)), label: "This week" },
    lastWeek: { start: addDays(thisWeekStart, -7), end: endOfDay(addDays(thisWeekStart, -1)), label: "Last week" },
    thisMonth: { start: new Date(now.getFullYear(), now.getMonth(), 1), end: endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)), label: "This month" },
    lastMonth: { start: new Date(now.getFullYear(), now.getMonth() - 1, 1), end: endOfDay(new Date(now.getFullYear(), now.getMonth(), 0)), label: "Last month" },
    thisYear: { start: new Date(now.getFullYear(), 0, 1), end: endOfDay(new Date(now.getFullYear(), 11, 31)), label: "This year" }
  };
  return periods[key] || periods.thisMonth;
}

function renderPeriodLabel() {
  document.getElementById("periodLabel").textContent = getPeriod().label;
}

function filteredTransactions(period) {
  return state.cashbook.filter((entry) => inPeriod(entry.date, period));
}

function monthlyRevenueData() {
  return monthSeries(state.cashbook, "date", "amount");
}

function dailyRevenueData(rows) {
  const grouped = groupSum(rows, (entry) => entry.date ? entry.date.toISOString().slice(0, 10) : "No date", "amount");
  return { labels: Object.keys(grouped).sort().map((key) => key === "No date" ? key : fmtDate(parseDate(key))), values: Object.keys(grouped).sort().map((key) => grouped[key]) };
}

function monthlyCountData(rows, dateKey) {
  const grouped = {};
  rows.forEach((row) => {
    const date = row[dateKey];
    if (!date) return;
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    grouped[key] = (grouped[key] || 0) + 1;
  });
  return { labels: Object.keys(grouped).sort().map(monthLabel), values: Object.keys(grouped).sort().map((key) => grouped[key]) };
}

function monthSeries(rows, dateKey, valueKey) {
  const grouped = groupSum(rows, (row) => {
    const date = row[dateKey];
    return date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}` : null;
  }, valueKey);
  const keys = Object.keys(grouped).filter(Boolean).sort();
  return { labels: keys.map(monthLabel), values: keys.map((key) => grouped[key]) };
}

function splitCollectionData(transactions) {
  return {
    labels: ["Cash", "Online/UPI", "Other"],
    values: [
      sumBy(transactions.filter(isCash), "amount"),
      sumBy(transactions.filter(isOnline), "amount"),
      sumBy(transactions.filter((entry) => !isCash(entry) && !isOnline(entry)), "amount")
    ]
  };
}

function countByData(rows, key) {
  const counts = {};
  rows.forEach((row) => {
    const label = row[key] || "Unknown";
    counts[label] = (counts[label] || 0) + 1;
  });
  return { labels: Object.keys(counts), values: Object.values(counts) };
}

function populatePlanFilter() {
  const select = document.getElementById("memberPlanFilter");
  const plans = [...new Set(state.members.map((member) => member.planType).filter(Boolean))].sort();
  select.innerHTML = `<option value="">All plans</option>${plans.map((plan) => `<option>${escapeHtml(plan)}</option>`).join("")}`;
}

function downloadMonthlySummary() {
  const period = getPeriod();
  const transactions = filteredTransactions(period);
  const rows = [
    ["Period", period.label],
    ["Total revenue", sumBy(transactions, "amount")],
    ["Cash collection", sumBy(transactions.filter(isCash), "amount")],
    ["Online collection", sumBy(transactions.filter(isOnline), "amount")],
    ["Admissions", state.members.filter((m) => inPeriod(m.startDate, period)).length],
    ["Renewals", state.renewals.filter((r) => inPeriod(r.date, period)).length]
  ];
  downloadCsv("zenith-monthly-summary.csv", rows);
}

function exportTableToCsv(tableId) {
  const table = document.getElementById(tableId);
  const rows = [...table.querySelectorAll("tr")].map((tr) => [...tr.children].map((cell) => cell.innerText.trim()));
  downloadCsv(`${tableId}.csv`, rows);
}

function downloadCsv(filename, rows) {
  const csv = rows.map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function pick(row, keys) {
  for (const key of keys) {
    if (row && row[key] !== undefined && row[key] !== null && row[key] !== "") return row[key];
  }
  return "";
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function text(value) {
  return value == null ? "" : String(value).trim();
}

function toNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  const cleaned = String(value ?? "").replace(/[^\d.-]/g, "");
  const number = Number(cleaned);
  return Number.isFinite(number) ? number : 0;
}

function parseDate(value) {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value)) return value;
  if (typeof value === "number") return new Date(Math.round((value - 25569) * 86400 * 1000));
  const raw = String(value).trim();
  const ddmmyyyy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (ddmmyyyy) {
    const year = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    return new Date(Number(year), Number(ddmmyyyy[2]) - 1, Number(ddmmyyyy[1]));
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function cleanMobile(value) {
  return String(value ?? "").replace(/[^\d]/g, "").replace(/^91(?=\d{10}$)/, "");
}

function normalizePlan(plan) {
  const lower = plan.toLowerCase();
  if (lower.includes("1") && lower.includes("year")) return "1 Year";
  if (lower.includes("12")) return "1 Year";
  if (lower.includes("6")) return "6 Months";
  if (lower.includes("3")) return "3 Months";
  if (lower.includes("1") || lower.includes("month")) return "1 Month";
  return plan || "Not specified";
}

function normalizePaymentStatus(status, pending) {
  const value = text(status);
  if (value) return value;
  if (pending <= 0) return "Paid";
  return "Pending";
}

function isCash(entry) {
  return contains(entry.paymentMode, ["cash"]);
}

function isOnline(entry) {
  return contains(entry.paymentMode, ["upi", "online", "bank", "gpay", "google pay", "phonepe", "paytm", "card", "imps", "neft"]);
}

function contains(value, needles) {
  const haystack = String(value || "").toLowerCase();
  return needles.some((needle) => haystack.includes(needle));
}

function collectionLabel(entry) {
  if (isCash(entry)) return "Cash";
  if (isOnline(entry)) return "UPI / Online";
  return "Other";
}

function transactionLabel(entry) {
  if (isAdmissionTransaction(entry)) return "Admission";
  if (isRenewalTransaction(entry)) return "Renewal";
  return "Other";
}

function isAdmissionTransaction(entry) {
  const type = text(entry.transactionType);
  const details = text(entry.memberName);

  if (isRenewalTransaction(entry)) return false;
  if (contains(type, ["new admission"])) return true;
  if (contains(details, ["new admission"])) return true;

  return false;
}

function isRenewalTransaction(entry) {
  return contains(`${entry.transactionType} ${entry.memberName} ${entry.source}`, ["renewal"]);
}

function countPlan(rows, planName) {
  return rows.filter((row) => row.planType === planName).length;
}

function countAgeBands(rows) {
  return rows.reduce((acc, row) => {
    const age = toNumber(row.age);
    if (!age) return acc;
    if (age < 25) acc.under25 += 1;
    else acc.over25 += 1;
    return acc;
  }, { under25: 0, over25: 0 });
}

function monthRevenue(date) {
  return sumBy(state.cashbook.filter((entry) => entry.date && entry.date.getFullYear() === date.getFullYear() && entry.date.getMonth() === date.getMonth()), "amount");
}

function periodAdmissionRevenue(period) {
  const cashbookAdmissionRevenue = filteredTransactions(period)
    .filter(isAdmissionTransaction)
    .reduce((sum, entry) => sum + receivedAmount(entry), 0);
  if (cashbookAdmissionRevenue > 0) return cashbookAdmissionRevenue;

  return state.admissions
    .filter((member) => inPeriod(member.startDate, period))
    .reduce((sum, member) => sum + receivedAmount(member), 0);
}

function periodRenewalRevenue(period) {
  const cashbookRenewalRevenue = filteredTransactions(period)
    .filter(isRenewalTransaction)
    .reduce((sum, entry) => sum + receivedAmount(entry), 0);
  if (cashbookRenewalRevenue > 0) return cashbookRenewalRevenue;

  return state.renewals
    .filter((renewal) => inPeriod(renewal.date || renewal.startDate, period))
    .reduce((sum, renewal) => sum + receivedAmount(renewal), 0);
}

function receivedAmount(record) {
  return Number(record.amountPaid) || Number(record.amount) || Number(record.finalAmount) || 0;
}

function sumBy(rows, key) {
  return rows.reduce((sum, row) => sum + (Number(row[key]) || 0), 0);
}

function groupSum(rows, keyFn, valueKey) {
  return rows.reduce((acc, row) => {
    const key = keyFn(row);
    if (!key) return acc;
    acc[key] = (acc[key] || 0) + (Number(row[valueKey]) || 0);
    return acc;
  }, {});
}

function inPeriod(date, period) {
  return date && date >= period.start && date <= period.end;
}

function inThisMonth(date) {
  const now = new Date();
  return date && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
}

function sameDay(a, b) {
  return a && b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function today() {
  return startOfDay(new Date());
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function endOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

function addDays(date, days) {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function daysBetween(start, end) {
  return Math.ceil((startOfDay(end) - startOfDay(start)) / 86400000);
}

function fmtDate(date) {
  return date ? shortDate.format(date) : "";
}

function monthLabel(key) {
  const [year, month] = key.split("-").map(Number);
  return new Date(year, month - 1, 1).toLocaleString("en-IN", { month: "short", year: "numeric" });
}

function badge(label, tone) {
  return `<span class="badge ${tone}">${escapeHtml(label || "")}</span>`;
}

function expiryLabel(daysLeft) {
  if (daysLeft < 0) return badge(`${Math.abs(daysLeft)} days expired`, "danger");
  if (daysLeft === 0) return badge("Expires today", "warning");
  return badge(`${daysLeft} days left`, daysLeft <= 3 ? "warning" : "success");
}

function whatsappLink(mobile, message) {
  const phone = cleanMobile(mobile);
  if (!phone) return "";
  return `<a class="wa-link" href="https://wa.me/91${phone}?text=${encodeURIComponent(message)}" target="_blank" rel="noopener"><i data-lucide="message-circle"></i><span>WhatsApp</span></a>`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  }[char]));
}

function setLoading(isLoading) {
  document.getElementById("loadingOverlay").classList.toggle("hidden", !isLoading);
}

function showStatus(message) {
  const status = document.getElementById("statusMessage");
  status.textContent = message;
  status.classList.remove("hidden");
}

function hideStatus() {
  document.getElementById("statusMessage").classList.add("hidden");
}

function toggleSidebar(open) {
  document.getElementById("sidebar").classList.toggle("open", open);
  document.getElementById("mobileBackdrop").classList.toggle("show", open);
}
