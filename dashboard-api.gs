/*
  Zenith Fitness Dashboard API
  Add this code to your Google Apps Script project.

  It is read-only: it does not append, update, delete, format, or rebuild any sheet.

  IMPORTANT:
  Your current project already has a doGet(e). Do not create a second doGet.
  Add this block near the top of your existing doGet(e), after the action line:

    if (action === "dashboardData") {
      return getDashboardData_();
    }

  Then redeploy the web app. The website will use ?action=dashboardData when it is available,
  and can fall back to your current ?action=getAllMembers endpoint while you are deploying.
*/

function getDashboardData_() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    const members = []
      .concat(readSheetObjects_(ss, "1 Month", { sourceSheet: "1 Month", planType: "1 Month" }))
      .concat(readSheetObjects_(ss, "3 Months", { sourceSheet: "3 Months", planType: "3 Months" }))
      .concat(readSheetObjects_(ss, "6 Months", { sourceSheet: "6 Months", planType: "6 Months" }))
      .concat(readSheetObjects_(ss, "1 Year", { sourceSheet: "1 Year", planType: "1 Year" }));

    const renewals = []
      .concat(readSheetObjects_(ss, "Renewals 1M", { sourceSheet: "Renewals 1M", planType: "1 Month" }))
      .concat(readSheetObjects_(ss, "Renewals 3M", { sourceSheet: "Renewals 3M", planType: "3 Months" }))
      .concat(readSheetObjects_(ss, "Renewals 6M", { sourceSheet: "Renewals 6M", planType: "6 Months" }))
      .concat(readSheetObjects_(ss, "Renewals 1Y", { sourceSheet: "Renewals 1Y", planType: "1 Year" }))
      .concat(readSheetObjects_(ss, "Renewals List History", { sourceSheet: "Renewals List History" }));

    const renewalsList = readSheetObjects_(ss, "Renewals List", { sourceSheet: "Renewals List" });
    const cashbook = readFirstAvailableSheetObjects_(ss, ["Daily_Cashbook", "Daily Cashbook"], { sourceSheet: "Daily_Cashbook" });
    const endOfDayReports = readSheetObjects_(ss, "End Of Day Report", { sourceSheet: "End Of Day Report" });
    const pendingAmounts = readSheetObjects_(ss, "Pending Amounts", { sourceSheet: "Pending Amounts" });
    const memberUpdatesLog = readSheetObjects_(ss, "Member Updates Log", { sourceSheet: "Member Updates Log" });
    const systemControl = readSheetObjects_(ss, "System Control", { sourceSheet: "System Control" });

    return json_({
      success: true,
      generatedAt: new Date(),
      members: members,
      cashbook: cashbook,
      endOfDayReports: endOfDayReports,
      pendingAmounts: pendingAmounts,
      renewals: renewals,
      renewalsList: renewalsList,
      memberUpdatesLog: memberUpdatesLog,
      systemControl: systemControl,
      counts: {
        members: members.length,
        cashbook: cashbook.length,
        pendingAmounts: pendingAmounts.length,
        renewals: renewals.length,
        renewalsList: renewalsList.length
      }
    });
  } catch (err) {
    return json_({
      success: false,
      message: "Dashboard data failed",
      error: err && err.message ? err.message : String(err)
    });
  }
}

function readSheetObjects_(ss, sheetName, defaults) {
  const sheet = ss.getSheetByName(sheetName);
  if (!sheet) return [];

  const range = sheet.getDataRange();
  const values = range.getValues();
  if (values.length < 2) return [];

  const headers = values[0].map(header => normalizeDashboardHeader_(header));
  const rows = [];

  for (let rowIndex = 1; rowIndex < values.length; rowIndex++) {
    const valuesRow = values[rowIndex];
    if (isDashboardEmptyRow_(valuesRow)) continue;
    if (isDashboardSectionRow_(valuesRow)) continue;

    const row = {};

    for (let colIndex = 0; colIndex < headers.length; colIndex++) {
      const key = headers[colIndex];
      if (!key) continue;
      row[key] = serializeDashboardValue_(valuesRow[colIndex]);
    }

    Object.keys(defaults || {}).forEach(key => {
      if (row[key] === undefined || row[key] === "") row[key] = defaults[key];
    });

    rows.push(addDashboardAliases_(row));
  }

  return rows;
}

function readFirstAvailableSheetObjects_(ss, sheetNames, defaults) {
  for (let i = 0; i < sheetNames.length; i++) {
    const rows = readSheetObjects_(ss, sheetNames[i], defaults);
    if (rows.length) return rows;
  }

  return [];
}

function addDashboardAliases_(row) {
  row.admissionId = firstNonEmptyDashboard_(row.admissionId, row.id, row.memberId);
  row.name = firstNonEmptyDashboard_(row.name, row.memberName);
  row.mobile = firstNonEmptyDashboard_(row.mobile, row.phone, row.contact);
  row.gender = firstNonEmptyDashboard_(row.gender);
  row.age = firstNonEmptyDashboard_(row.age);
  row.planType = firstNonEmptyDashboard_(row.planType, row.plan, row.package, row.sourceSheet);
  row.startDate = firstNonEmptyDashboard_(row.startDate, row.admissionDate, row.date);
  row.endDate = firstNonEmptyDashboard_(row.endDate, row.expiryDate, row.validTill, row.renewalDate);
  row.finalAmount = firstNonEmptyDashboard_(row.finalAmount, row.amount, row.totalAmount, row.fees);
  row.amountPaid = firstNonEmptyDashboard_(row.amountPaid, row.paid, row.received);
  row.pendingAmount = firstNonEmptyDashboard_(row.pendingAmount, row.balance);
  row.paymentMode = firstNonEmptyDashboard_(row.paymentMode, row.modeOfPayment, row.mode);
  row.paymentStatus = firstNonEmptyDashboard_(row.paymentStatus, row.status);
  row.transactionType = firstNonEmptyDashboard_(row.transactionType, row.type, row.category);
  row.memberName = firstNonEmptyDashboard_(row.memberName, row.name, row.remark);
  row.dueDate = firstNonEmptyDashboard_(row.dueDate, row.endDate);
  row.reminderStatus = firstNonEmptyDashboard_(row.reminderStatus, row.reminderSent, row.renewalReminderStatus);

  return row;
}

function normalizeDashboardHeader_(header) {
  const text = String(header || "").trim();
  if (!text) return "";

  const known = {
    "Admission ID": "admissionId",
    "Member ID": "memberId",
    "ID": "id",
    "Name": "name",
    "Member Name": "memberName",
    "Mobile": "mobile",
    "Phone": "phone",
    "Contact": "contact",
    "Gender": "gender",
    "Age": "age",
    "Plan": "plan",
    "Plan Type": "planType",
    "Package": "package",
    "Category": "category",
    "Date": "date",
    "Start Date": "startDate",
    "Admission Date": "admissionDate",
    "End Date": "endDate",
    "Expiry Date": "expiryDate",
    "Renewal Date": "renewalDate",
    "Valid Till": "validTill",
    "Time": "time",
    "Amount": "amount",
    "Total Amount": "totalAmount",
    "Final Amount": "finalAmount",
    "Amount Paid": "amountPaid",
    "Paid": "paid",
    "Received": "received",
    "Pending Amount": "pendingAmount",
    "Balance": "balance",
    "Discount": "discount",
    "Payment Mode": "paymentMode",
    "Mode Of Payment": "modeOfPayment",
    "Mode of Payment": "modeOfPayment",
    "Mode": "mode",
    "Payment Status": "paymentStatus",
    "Status": "status",
    "Transaction Type": "transactionType",
    "Admission / Renewal / Other": "transactionType",
    "Admission/Renewal/Other": "transactionType",
    "Remark": "remark",
    "Type": "type",
    "Source": "source",
    "Entry Type": "entryType",
    "Remarks": "remarks",
    "Timestamp": "timestamp",
    "Due Date": "dueDate",
    "Reminder Sent": "reminderSent",
    "Reminder Status": "reminderStatus",
    "Renewal Reminder Status": "renewalReminderStatus",
    "Feedback Message Status": "feedbackMessageStatus",
    "WhatsApp Message": "whatsappMessage",
    "Reminder Message": "reminderMessage",
    "Birth Date": "birthDate",
    "Address": "address",
    "Medical History": "medicalHistory"
  };

  if (known[text]) return known[text];

  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+(.)/g, (_, chr) => chr.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, "")
    .replace(/^[A-Z]/, chr => chr.toLowerCase());
}

function serializeDashboardValue_(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "dd-MM-yyyy");
  }

  if (typeof value === "number") {
    return value;
  }

  return String(value == null ? "" : value).trim();
}

function isDashboardEmptyRow_(row) {
  return row.every(value => String(value == null ? "" : value).trim() === "");
}

function isDashboardSectionRow_(row) {
  const filled = row.filter(value => String(value == null ? "" : value).trim() !== "");
  if (filled.length !== 1) return false;

  const only = String(filled[0]).trim();
  return /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|\d{1,2}-\d{4}|\d{4})/i.test(only);
}

function firstNonEmptyDashboard_() {
  for (let i = 0; i < arguments.length; i++) {
    const value = arguments[i];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}
