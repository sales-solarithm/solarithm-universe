import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  addDoc,
  deleteDoc,
  writeBatch,
  query,
  where,
  or,
  Firestore
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { COLLECTIONS } from '@/src/config/schema';
import { formatIndianName, isZeroOrPositive, parseSafeDate } from '@/src/lib/projectUtils';

import { sanitizeFirestorePayload } from './firestoreSanitizer';
export { sanitizeFirestorePayload };

const EMPTY_PLACEHOLDER_VALUES = new Set([
  'na',
  'n/a',
  'nil',
  'none',
  'null',
  'undefined',
  '—',
  '-',
  '--'
]);

/**
 * Safely converts an identifier or ID string (PAN, Aadhaar, Bank Acc, Phone, etc.)
 * without numeric truncation or scientific notation corruption.
 */
export function safeStringIdentifier(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? value.toLocaleString('fullwide', { useGrouping: false, maximumFractionDigits: 0 })
      : '';
  }
  return String(value).trim();
}

/**
 * Converts blank placeholders ('NA', 'N/A', '—', '-', 'null', etc.) into empty string ''.
 */
export function cleanSpreadsheetText(value: unknown): string {
  const str = safeStringIdentifier(value);
  if (!str) return '';
  if (EMPTY_PLACEHOLDER_VALUES.has(str.toLowerCase())) {
    return '';
  }
  return str;
}

/**
 * Normalizes employee system roles while preserving custom roles in lowercase/trimmed form.
 */
export function normalizeEmployeeRole(rawRole: unknown): string {
  const s = cleanSpreadsheetText(rawRole).toLowerCase();
  if (!s) return 'employee';
  if (s === 'owner' || s === 'executive owner') return 'owner';
  if (s === 'designer' || s === 'design engineer' || s === 'solar engineer') return 'designer';
  if (s === 'lead designer' || s === 'lead_designer') return 'lead_designer';
  if (
    s === 'sales' ||
    s === 'sales executive' ||
    s === 'sales rep' ||
    s === 'sales representative'
  ) {
    return 'sales';
  }
  return s;
}

function formatYmd(year: number, month: number, day: number): string {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return '';
  }
  const check = new Date(year, month - 1, day);
  if (
    isNaN(check.getTime()) ||
    check.getFullYear() !== year ||
    check.getMonth() !== month - 1 ||
    check.getDate() !== day
  ) {
    return '';
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12
};

/**
 * Parses Excel serial dates, M/D/YYYY, DD/MM/YYYY, YYYY-MM-DD, DD-MMM-YYYY, Date, or Firestore Timestamps
 * into canonical 'YYYY-MM-DD' ISO date strings without swapping month/day or losing DOB.
 */
export function parseSpreadsheetDateToIso(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';

  // 1. Numeric Excel serial date (when read with cellDates: false, raw: true)
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return '';
    if (value > 1 && value < 200000) {
      const parsed = XLSX.SSF.parse_date_code(value);
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return formatYmd(parsed.y, parsed.m, parsed.d);
      }
    }
    const tsDate = parseSafeDate(value);
    if (tsDate) {
      return formatYmd(tsDate.getFullYear(), tsDate.getMonth() + 1, tsDate.getDate());
    }
    return '';
  }

  // 2. Date instance or Firestore Timestamp
  if (
    value instanceof Date ||
    typeof (value as any)?.toDate === 'function' ||
    typeof (value as any)?.seconds === 'number' ||
    typeof (value as any)?._seconds === 'number'
  ) {
    const parsed = parseSafeDate(value);
    return parsed ? formatYmd(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate()) : '';
  }

  const str = cleanSpreadsheetText(value);
  if (!str) return '';

  // 3. Stringified Excel serial number (e.g. "45321")
  if (/^\d{4,6}(\.\d+)?$/.test(str)) {
    const num = Number(str);
    if (Number.isFinite(num) && num > 1000 && num < 200000) {
      const parsed = XLSX.SSF.parse_date_code(num);
      if (parsed && parsed.y && parsed.m && parsed.d) {
        return formatYmd(parsed.y, parsed.m, parsed.d);
      }
    }
  }

  // 4. Canonical YYYY-MM-DD / YYYY/MM/DD / YYYY.MM.DD (with optional ISO time)
  const ymdMatch = str.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})(?:[\sT].*)?$/);
  if (ymdMatch) {
    return formatYmd(
      parseInt(ymdMatch[1], 10),
      parseInt(ymdMatch[2], 10),
      parseInt(ymdMatch[3], 10)
    );
  }

  // 5. Slash/dash/dot 4-digit-year dates: DD/MM/YYYY or M/D/YYYY
  const dmyOrMdyMatch = str.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})(?:[\sT].*)?$/);
  if (dmyOrMdyMatch) {
    const a = parseInt(dmyOrMdyMatch[1], 10);
    const b = parseInt(dmyOrMdyMatch[2], 10);
    const y = parseInt(dmyOrMdyMatch[3], 10);
    if (a > 12 && b >= 1 && b <= 12) {
      // Unambiguous DD/MM/YYYY
      return formatYmd(y, b, a);
    }
    if (b > 12 && a >= 1 && a <= 12) {
      // Unambiguous M/D/YYYY
      return formatYmd(y, a, b);
    }
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12) {
      // Standard Indian DD/MM/YYYY when text date is ambiguous
      return formatYmd(y, b, a);
    }
    return '';
  }

  // 6. Named month formats: "15-Jan-2024", "15 Jan 1995", "Jan 15, 2024"
  const namedDmyMatch = str.match(/^(\d{1,2})[\s\-/.]([A-Za-z]+)[\s\-/.](\d{2,4})$/);
  if (namedDmyMatch) {
    const day = parseInt(namedDmyMatch[1], 10);
    const month = MONTH_NAME_MAP[namedDmyMatch[2].toLowerCase()];
    let year = parseInt(namedDmyMatch[3], 10);
    if (year < 100) year += year < 50 ? 2000 : 1900;
    if (month) return formatYmd(year, month, day);
  }

  const namedMdyMatch = str.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{2,4})$/);
  if (namedMdyMatch) {
    const month = MONTH_NAME_MAP[namedMdyMatch[1].toLowerCase()];
    const day = parseInt(namedMdyMatch[2], 10);
    let year = parseInt(namedMdyMatch[3], 10);
    if (year < 100) year += year < 50 ? 2000 : 1900;
    if (month) return formatYmd(year, month, day);
  }

  // 7. 2-digit year slash/dash dates (e.g. M/D/YY or DD/MM/YY)
  const shortYearMatch = str.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2})$/);
  if (shortYearMatch) {
    const a = parseInt(shortYearMatch[1], 10);
    const b = parseInt(shortYearMatch[2], 10);
    const yy = parseInt(shortYearMatch[3], 10);
    const y = yy < 50 ? 2000 + yy : 1900 + yy;
    if (a > 12 && b >= 1 && b <= 12) return formatYmd(y, b, a);
    if (b > 12 && a >= 1 && a <= 12) return formatYmd(y, a, b);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12) return formatYmd(y, b, a);
  }

  const fallback = parseSafeDate(str);
  return fallback ? formatYmd(fallback.getFullYear(), fallback.getMonth() + 1, fallback.getDate()) : '';
}

/**
 * Normalizes date values, explicitly returning `null` if empty or missing (Audit ING-01)
 */
export function safeDateFallback(value: unknown): string | null {
  const iso = parseSpreadsheetDateToIso(value);
  return iso || null;
}

function normalizeHeaderKey(key: string): string {
  return String(key || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Maps raw spreadsheet rows (case-insensitive & punctuation-insensitive headers)
 * supporting both `employee details.xlsx` and `Solarithm_Workforce_Roster` schemas.
 */
export function parseEmployeeSpreadsheetRows(rawJson: any[]): any[] {
  return (rawJson || [])
    .map((row, idx) => {
      if (!row || typeof row !== 'object') return null;

      const normMap = new Map<string, unknown>();
      Object.entries(row).forEach(([k, v]) => {
        const nk = normalizeHeaderKey(k);
        if (nk && !normMap.has(nk)) {
          normMap.set(nk, v);
        }
      });

      const pickRaw = (aliases: string[]): unknown => {
        for (const alias of aliases) {
          if (normMap.has(alias)) {
            const val = normMap.get(alias);
            if (val !== null && val !== undefined && String(val).trim() !== '') {
              return val;
            }
          }
        }
        return '';
      };

      const pickClean = (aliases: string[]): string => cleanSpreadsheetText(pickRaw(aliases));

      const rawEmpId = pickClean(['employeeid', 'empid', 'id', 'staffid']);
      const empId = (rawEmpId || `SDM-EMP-${String(idx + 100).padStart(3, '0')}`).toUpperCase();
      const name = pickClean(['fullname', 'name', 'employeename', 'staffname']) || 'New Staff';
      const email = pickClean([
        'officialworkemail',
        'workemail',
        'officialemail',
        'email',
        'companyemail'
      ]).toLowerCase();
      const personalEmail = pickClean([
        'personalemailaddress',
        'personalemail',
        'alternateemail'
      ]).toLowerCase();
      const mobile = pickClean(['mobile', 'phone', 'phonenumber', 'contact', 'contactnumber']);
      const department = pickClean(['department', 'dept']) || 'General';
      const designation = pickClean(['designation', 'title', 'jobtitle']) || '';
      const role = normalizeEmployeeRole(pickRaw(['systemrole', 'role']));

      const rawBasicCell = pickRaw([
        'basicmonthlypay',
        'basicpay',
        'basic',
        'basicpayinr',
        'basicsalary'
      ]);
      let basic = 0;
      const cleanedBasicStr = cleanSpreadsheetText(rawBasicCell).replace(/[₹,\s]/g, '');
      if (cleanedBasicStr !== '' && isZeroOrPositive(cleanedBasicStr)) {
        basic = Number(cleanedBasicStr);
      }

      const dateOfJoining = parseSpreadsheetDateToIso(
        pickRaw(['dateofjoiningyyyymmdd', 'dateofjoining', 'doj', 'joiningdate'])
      );
      const dateOfBirth = parseSpreadsheetDateToIso(
        pickRaw(['dateofbirthyyyymmdd', 'dateofbirth', 'dob', 'birthdate'])
      );

      const bankName = pickClean(['bankname', 'bank']);
      const accountNumber = pickClean(['accountnumber', 'bankaccno', 'accno', 'bankaccountnumber']);
      const ifscCode = pickClean(['ifsccode', 'ifsc']).toUpperCase();
      const pan = pickClean(['pancardnumber', 'pan', 'pannumber']).toUpperCase();
      const aadhaarCardNumber = pickClean([
        'aadhaarcardnumber',
        'aadhaarnumber',
        'aadhaar',
        'aadharcardnumber',
        'aadharnumber',
        'aadhar'
      ]).replace(/\s+/g, '');
      const houseAddress = pickClean([
        'houseaddress',
        'permanenthouseaddress',
        'permanentaddress',
        'address',
        'residentialaddress'
      ]);

      const rawStatus = pickClean(['status', 'accountstatus', 'employeestatus']).toLowerCase();
      const rawActive = pickClean(['active', 'isactive']).toLowerCase();
      const isExplicitlyDisabled =
        rawStatus === 'inactive' ||
        rawStatus === 'disabled' ||
        rawActive === 'false' ||
        rawActive === 'no' ||
        rawActive === '0';
      const status: 'active' | 'inactive' | 'on_leave' = isExplicitlyDisabled
        ? 'inactive'
        : rawStatus === 'on_leave' || rawStatus === 'on leave'
        ? 'on_leave'
        : 'active';

      // Skip completely empty trailing Excel rows
      if (!rawEmpId && !email && name === 'New Staff') {
        return null;
      }

      return {
        empId,
        employeeId: empId,
        name,
        email,
        personalEmail,
        personalEmailAddress: personalEmail,
        phone: mobile,
        mobile,
        department,
        designation,
        role,
        basic,
        basicPay: basic,
        dateOfJoining,
        doj: dateOfJoining,
        dateOfBirth,
        dob: dateOfBirth,
        bankName,
        bank: bankName,
        accountNumber,
        accNo: accountNumber,
        ifscCode,
        ifsc: ifscCode,
        pan,
        panCardNumber: pan,
        aadhaarCardNumber,
        houseAddress,
        status,
        active: !isExplicitlyDisabled && status !== 'inactive'
      };
    })
    .filter(Boolean);
}

/**
 * Forces specified columns in an XLSX worksheet to be stored strictly as text cells
 * so long numbers (Account Number, Aadhaar Card Number) never convert to scientific notation.
 */
export function formatExcelStringColumns(ws: XLSX.WorkSheet, headerNames: string[]): void {
  if (!ws || !ws['!ref']) return;
  const range = XLSX.utils.decode_range(ws['!ref']);
  const targetHeaders = new Set(headerNames.map((h) => h.trim().toLowerCase()));
  const colIndices: number[] = [];

  for (let c = range.s.c; c <= range.e.c; c++) {
    const headerAddr = XLSX.utils.encode_cell({ r: range.s.r, c });
    const headerCell = ws[headerAddr];
    const headerVal = String(headerCell?.v || '').trim().toLowerCase();
    if (targetHeaders.has(headerVal)) {
      colIndices.push(c);
    }
  }

  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    for (const c of colIndices) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell && cell.v !== undefined && cell.v !== null && cell.v !== '') {
        cell.t = 's';
        cell.v = safeStringIdentifier(cell.v);
        cell.z = '@';
        delete cell.w;
      }
    }
  }
}

export interface NormalizedEmployeePayload {
  email: string;
  officialEmail: string;
  officialWorkEmail: string;
  workEmail: string;
  name: string;
  phone: string;
  mobile: string;
  department: string;
  designation: string;
  role: string;
  employeeId: string;
  empId: string;
  dateOfJoining: string | null;
  doj: string | null;
  dateOfBirth: string | null;
  dob: string | null;
  bankName: string;
  bank: string;
  accountNumber: string;
  accNo: string;
  ifscCode: string;
  ifsc: string;
  panCardNumber: string;
  pan: string;
  aadhaarCardNumber: string;
  houseAddress: string;
  personalEmail: string;
  personalEmailAddress: string;
  uan: string;
  pfNo: string;
  esicNo: string;
  basic: number;
  basicPay: number;
  status: 'active' | 'inactive' | 'on_leave';
  active: boolean;
  createdAt: string;
  updatedAt: string;
  authUid?: string;
  uid?: string;
  [key: string]: any;
}

/**
 * Normalizes raw employee form data with safe fallbacks and zero preservation.
 */
export function buildNormalizedEmployeePayload(
  formData: any,
  existingData?: any
): NormalizedEmployeePayload {
  const cleanEmail = cleanSpreadsheetText(formData.email ?? existingData?.email ?? '').toLowerCase();
  const cleanEmpId = cleanSpreadsheetText(
    formData.empId ?? formData.employeeId ?? existingData?.empId ?? existingData?.employeeId ?? ''
  ).toUpperCase();
  const cleanName = formatIndianName(
    cleanSpreadsheetText(formData.name ?? existingData?.name ?? '') || 'Unnamed Employee'
  );

  // Safe phone fallback to ""
  const cleanPhone = cleanSpreadsheetText(
    formData.phone ??
      formData.mobile ??
      formData.phoneNumber ??
      formData.contact ??
      existingData?.phone ??
      existingData?.mobile ??
      existingData?.phoneNumber ??
      ''
  );

  // Safe personal email
  const personalEmail = cleanSpreadsheetText(
    formData.personalEmail ??
      formData.personalEmailAddress ??
      existingData?.personalEmail ??
      existingData?.personalEmailAddress ??
      ''
  ).toLowerCase();

  // Safe dates normalized to YYYY-MM-DD falling back to null
  const dateOfJoining = safeDateFallback(
    formData.dateOfJoining !== undefined
      ? formData.dateOfJoining
      : formData.doj !== undefined
      ? formData.doj
      : existingData?.dateOfJoining ?? existingData?.doj
  );
  const dateOfBirth = safeDateFallback(
    formData.dateOfBirth !== undefined
      ? formData.dateOfBirth
      : formData.dob !== undefined
      ? formData.dob
      : existingData?.dateOfBirth ?? existingData?.dob
  );

  // Zero-safe salary calculation (0 stays 0)
  const rawBasic = formData.basic ?? formData.basicPay ?? existingData?.basic ?? existingData?.basicPay;
  const basicSalary = isZeroOrPositive(rawBasic) ? Number(rawBasic) : 0;

  // Banking & Identifiers (strip NA / placeholder markers)
  const bankName = cleanSpreadsheetText(
    formData.bankName !== undefined
      ? formData.bankName
      : formData.bank !== undefined
      ? formData.bank
      : existingData?.bankName ?? existingData?.bank ?? ''
  );
  const accountNumber = cleanSpreadsheetText(
    formData.accountNumber !== undefined
      ? formData.accountNumber
      : formData.accNo !== undefined
      ? formData.accNo
      : existingData?.accountNumber ?? existingData?.accNo ?? ''
  );
  const ifscCode = cleanSpreadsheetText(
    formData.ifscCode !== undefined
      ? formData.ifscCode
      : formData.ifsc !== undefined
      ? formData.ifsc
      : existingData?.ifscCode ?? existingData?.ifsc ?? ''
  ).toUpperCase();
  const panCardNumber = cleanSpreadsheetText(
    formData.panCardNumber !== undefined
      ? formData.panCardNumber
      : formData.pan !== undefined
      ? formData.pan
      : existingData?.panCardNumber ?? existingData?.pan ?? ''
  ).toUpperCase();
  const aadhaarCardNumber = cleanSpreadsheetText(
    formData.aadhaarCardNumber !== undefined
      ? formData.aadhaarCardNumber
      : existingData?.aadhaarCardNumber ?? ''
  ).replace(/\s+/g, '');
  const houseAddress = cleanSpreadsheetText(
    formData.houseAddress !== undefined ? formData.houseAddress : existingData?.houseAddress ?? ''
  );
  const uan = cleanSpreadsheetText(formData.uan ?? existingData?.uan ?? '');
  const pfNo = cleanSpreadsheetText(formData.pfNo ?? existingData?.pfNo ?? '');
  const esicNo = cleanSpreadsheetText(formData.esicNo ?? existingData?.esicNo ?? '');

  const rawNormalizedStatus = cleanSpreadsheetText(
    formData.status ?? existingData?.status ?? 'active'
  ).toLowerCase();
  const status: 'active' | 'inactive' | 'on_leave' =
    rawNormalizedStatus === 'inactive' || rawNormalizedStatus === 'disabled'
      ? 'inactive'
      : rawNormalizedStatus === 'on_leave' || rawNormalizedStatus === 'on leave'
      ? 'on_leave'
      : 'active';
  const active = status !== 'inactive';

  const now = new Date().toISOString();
  const createdAt = existingData?.createdAt || formData.createdAt || now;

  const department =
    cleanSpreadsheetText(formData.department ?? existingData?.department ?? '') ||
    'Solar Design & Engineering';
  const designation =
    cleanSpreadsheetText(formData.designation ?? existingData?.designation ?? '') || 'Associate';
  const role = normalizeEmployeeRole(formData.role ?? existingData?.role ?? 'employee');

  const payload: NormalizedEmployeePayload = {
    email: cleanEmail,
    officialEmail: cleanEmail,
    officialWorkEmail: cleanEmail,
    workEmail: cleanEmail,
    name: cleanName,
    phone: cleanPhone,
    mobile: cleanPhone,
    department,
    designation,
    role,
    employeeId: cleanEmpId,
    empId: cleanEmpId,
    dateOfJoining,
    doj: dateOfJoining,
    dateOfBirth,
    dob: dateOfBirth,
    bankName,
    bank: bankName,
    accountNumber,
    accNo: accountNumber,
    ifscCode,
    ifsc: ifscCode,
    panCardNumber,
    pan: panCardNumber,
    aadhaarCardNumber,
    houseAddress,
    personalEmail,
    personalEmailAddress: personalEmail,
    uan,
    pfNo,
    esicNo,
    basic: basicSalary,
    basicPay: basicSalary,
    status,
    active,
    createdAt,
    updatedAt: now
  };

  if (formData.authUid || existingData?.authUid || formData.uid || existingData?.uid) {
    const canonicalUid = formData.authUid || existingData?.authUid || formData.uid || existingData?.uid;
    payload.authUid = canonicalUid;
    payload.uid = canonicalUid;
  }

  return payload;
}

/**
 * Resolves or discovers the canonical Auth UID for a given email address.
 * Searches `/users` by email. If none exists, generates a canonical Firestore UID reference.
 */
export async function resolveCanonicalAuthUid(
  dbInstance: Firestore,
  email: string,
  hintUid?: string
): Promise<string> {
  if (hintUid && hintUid.trim() && !hintUid.includes('@')) {
    return hintUid.trim();
  }

  const cleanEmail = email.trim().toLowerCase();
  if (cleanEmail && dbInstance) {
    try {
      const q = query(collection(dbInstance, COLLECTIONS.USERS), where('email', '==', cleanEmail));
      const snap = await getDocs(q);
      for (const docSnap of snap.docs) {
        const data = docSnap.data();
        if (data.authUid && !String(data.authUid).includes('@')) return String(data.authUid);
        if (data.uid && !String(data.uid).includes('@')) return String(data.uid);
        if (docSnap.id && !docSnap.id.includes('@') && !docSnap.id.includes('_')) {
          return docSnap.id;
        }
      }
    } catch (err) {
      console.warn('[userService] Failed to query existing user by email:', err);
    }
  }

  // Generate canonical document UID directly via Firestore
  return doc(collection(dbInstance, COLLECTIONS.USERS)).id;
}

/**
 * Provisions or synchronizes employee data to both /employees/{empId} and /users/{uid} (Audit DAT-01).
 * Automatically migrates/deletes duplicate /employees and /users documents sharing the same email or empId
 * under an older doc ID (e.g. SDM-JS-001 -> SOL-JS-003, SOL-SGM-001 -> SGM-OW-001, des-*).
 */
export async function provisionUserAndEmployee(
  dbInstance: Firestore,
  formData: any,
  options?: {
    existingEmployee?: any;
    authUid?: string;
    existingMatches?: any[];
  }
): Promise<{
  uid: string;
  empId: string;
  payload: NormalizedEmployeePayload;
}> {
  const normalized = buildNormalizedEmployeePayload(formData, options?.existingEmployee);
  const empDocId = normalized.empId || options?.existingEmployee?.id || `emp_${Date.now()}`;

  // Collect primary email aliases for compact duplicate discovery
  const lookupEmails = Array.from(
    new Set(
      [
        normalized.email,
        normalized.personalEmail,
        normalized.personalEmailAddress,
        cleanSpreadsheetText(formData?.officialEmail).toLowerCase(),
        cleanSpreadsheetText(formData?.officialWorkEmail).toLowerCase()
      ].filter(Boolean)
    )
  );

  const duplicateEmpIdsToDelete = new Set<string>();
  const duplicateUserIdsToDelete = new Set<string>();
  let discoveredAuthUid = options?.authUid || normalized.authUid || normalized.uid || '';
  let preservedCreatedAt = '';
  let preservedPasswordActivatedAt = '';
  let preservedLastLoginAt = '';

  const inspectMatchedDoc = (docId: string, data: any, coll: 'employees' | 'users') => {
    const candidateUid = data?.authUid || data?.uid || (coll === 'users' && !docId.includes('_') && !docId.includes('@') ? docId : '');
    if (candidateUid && !discoveredAuthUid) {
      discoveredAuthUid = String(candidateUid).trim();
    }
    if (!preservedCreatedAt && data?.createdAt) preservedCreatedAt = data.createdAt;
    if (!preservedPasswordActivatedAt && data?.passwordActivatedAt) {
      preservedPasswordActivatedAt = data.passwordActivatedAt;
    }
    if (!preservedLastLoginAt && data?.lastLoginAt) {
      preservedLastLoginAt = data.lastLoginAt;
    }
    if (coll === 'employees' && docId !== empDocId) {
      duplicateEmpIdsToDelete.add(docId);
    }
    if (coll === 'users' && docId) {
      duplicateUserIdsToDelete.add(docId);
    }
  };

  // Seed duplicate discovery from in-memory matches when supplied by caller (0 extra Firestore reads)
  if (Array.isArray(options?.existingMatches)) {
    const emailSet = new Set(lookupEmails);
    const targetEmpId = String(normalized.empId || '').trim().toLowerCase();
    options.existingMatches.forEach((rec) => {
      if (!rec) return;
      const recEmails = [rec.email, rec.officialEmail, rec.officialWorkEmail, rec.personalEmail, rec.personalEmailAddress]
        .map((e) => String(e || '').trim().toLowerCase())
        .filter(Boolean);
      const recEmpId = String(rec.empId || rec.employeeId || '').trim().toLowerCase();
      const isMatch =
        (targetEmpId && recEmpId === targetEmpId) ||
        recEmails.some((em) => emailSet.has(em));
      if (!isMatch) return;
      if (rec.id) inspectMatchedDoc(String(rec.id), rec, 'employees');
      const linkedUserId = String(rec.authUid || rec.uid || '').trim();
      if (linkedUserId) inspectMatchedDoc(linkedUserId, rec, 'users');
    });
  }

  if (dbInstance) {
    // 1. Direct read of canonical /employees/{empDocId}
    const directRead = getDoc(doc(dbInstance, COLLECTIONS.EMPLOYEES, empDocId))
      .then((snap) => {
        if (snap.exists()) inspectMatchedDoc(snap.id, snap.data(), 'employees');
      })
      .catch(() => {});

    // 2. Compact or() queries (at most 1 per collection instead of 18-40 separate where() queries)
    const clauses: ReturnType<typeof where>[] = [];
    lookupEmails.forEach((em) => {
      clauses.push(where('email', '==', em));
      clauses.push(where('personalEmail', '==', em));
    });
    if (normalized.empId) {
      clauses.push(where('empId', '==', normalized.empId));
    }

    const lookupTasks: Promise<void>[] = [directRead];
    if (clauses.length > 0) {
      const empColl = collection(dbInstance, COLLECTIONS.EMPLOYEES);
      const userColl = collection(dbInstance, COLLECTIONS.USERS);
      const empQuery = clauses.length === 1 ? query(empColl, clauses[0]) : query(empColl, or(...clauses));
      const userQuery = clauses.length === 1 ? query(userColl, clauses[0]) : query(userColl, or(...clauses));
      lookupTasks.push(
        getDocs(empQuery)
          .then((snap) => {
            snap.forEach((d) => inspectMatchedDoc(d.id, d.data(), 'employees'));
          })
          .catch(() => {})
      );
      lookupTasks.push(
        getDocs(userQuery)
          .then((snap) => {
            snap.forEach((d) => inspectMatchedDoc(d.id, d.data(), 'users'));
          })
          .catch(() => {})
      );
    }

    await Promise.all(lookupTasks);
  }

  if (options?.existingEmployee?.id && options.existingEmployee.id !== empDocId) {
    duplicateEmpIdsToDelete.add(options.existingEmployee.id);
  }

  // Resolve canonical Auth UID (prefer existing real Auth UID over generating a new ID)
  const canonicalUid = await resolveCanonicalAuthUid(
    dbInstance,
    normalized.email,
    discoveredAuthUid
  );

  normalized.authUid = canonicalUid;
  normalized.uid = canonicalUid;
  if (preservedCreatedAt && !formData.createdAt && !options?.existingEmployee?.createdAt) {
    normalized.createdAt = preservedCreatedAt;
  }
  if (preservedPasswordActivatedAt) {
    normalized.passwordActivatedAt = preservedPasswordActivatedAt;
  }
  if (preservedLastLoginAt) {
    normalized.lastLoginAt = preservedLastLoginAt;
  }

  const sanitizedPayload = sanitizeFirestorePayload(normalized);

  // 1. Write canonical /employees/{empId}
  try {
    await setDoc(
      doc(dbInstance, COLLECTIONS.EMPLOYEES, empDocId),
      {
        ...sanitizedPayload,
        id: empDocId
      },
      { merge: true }
    );
  } catch (empErr) {
    console.warn('[userService] /employees setDoc warning:', empErr);
  }

  // 2. Write canonical /users/{uid}
  try {
    await setDoc(
      doc(dbInstance, COLLECTIONS.USERS, canonicalUid),
      {
        ...sanitizedPayload,
        id: canonicalUid,
        uid: canonicalUid,
        authUid: canonicalUid
      },
      { merge: true }
    );
  } catch (userErr) {
    console.warn('[userService] /users setDoc warning:', userErr);
  }

  // 2b. Sync stripped non-PII /staffDirectory/{empId} doc for employee dropdowns
  try {
    await setDoc(
      doc(dbInstance, COLLECTIONS.STAFF_DIRECTORY, empDocId),
      buildStaffDirectoryPayload(empDocId, sanitizedPayload)
    );
  } catch (dirErr) {
    console.warn('[userService] /staffDirectory setDoc warning:', dirErr);
  }

  // 3. Migrate/delete old duplicate /employees/{oldId} and /users/{oldId} docs
  duplicateUserIdsToDelete.delete(canonicalUid);
  const cleanupDeletes: Promise<void>[] = [];
  duplicateEmpIdsToDelete.forEach((oldEmpId) => {
    cleanupDeletes.push(
      deleteDoc(doc(dbInstance, COLLECTIONS.EMPLOYEES, oldEmpId)).catch((err) => {
        console.warn(`[userService] Failed cleaning duplicate /employees/${oldEmpId}:`, err);
      })
    );
    cleanupDeletes.push(
      deleteDoc(doc(dbInstance, COLLECTIONS.STAFF_DIRECTORY, oldEmpId)).catch((err) => {
        console.warn(`[userService] Failed cleaning duplicate /staffDirectory/${oldEmpId}:`, err);
      })
    );
  });
  duplicateUserIdsToDelete.forEach((oldUserId) => {
    cleanupDeletes.push(
      deleteDoc(doc(dbInstance, COLLECTIONS.USERS, oldUserId)).catch((err) => {
        console.warn(`[userService] Failed cleaning duplicate /users/${oldUserId}:`, err);
      })
    );
  });
  if (cleanupDeletes.length > 0) {
    await Promise.all(cleanupDeletes);
  }

  return {
    uid: canonicalUid,
    empId: empDocId,
    payload: sanitizedPayload
  };
}

/**
 * Permanently deletes an employee and ALL linked records across BOTH /employees and /users
 * matching doc ID, empId/employeeId, uid/authUid, or any work/personal/auth email alias.
 */
export async function deleteUserAndEmployeeRecord(
  dbInstance: Firestore,
  employeeId: string,
  linkedUid?: string,
  email?: string,
  extra?: {
    empId?: string;
    personalEmail?: string;
    officialEmail?: string;
    existingMatches?: any[];
  }
): Promise<void> {
  if (!dbInstance) return;

  const docRefsToDelete = new Map<string, ReturnType<typeof doc>>();
  const addRef = (coll: string, docId: string) => {
    const clean = String(docId || '').trim();
    if (!clean) return;
    docRefsToDelete.set(`${coll}/${clean}`, doc(dbInstance, coll, clean));
  };

  const uidCandidates = new Set<string>();
  const empIdCandidates = new Set<string>();
  const emailCandidates = new Set<string>();

  if (linkedUid && linkedUid.trim()) uidCandidates.add(linkedUid.trim());
  if (extra?.empId && extra.empId.trim()) empIdCandidates.add(extra.empId.trim());
  [email, extra?.personalEmail, extra?.officialEmail].forEach((e) => {
    if (e && e.trim()) emailCandidates.add(e.trim().toLowerCase());
  });

  // Include in-memory matched records when supplied to avoid unnecessary query fan-out
  if (Array.isArray(extra?.existingMatches)) {
    extra.existingMatches.forEach((rec) => {
      if (!rec) return;
      if (rec.id) {
        addRef(COLLECTIONS.EMPLOYEES, String(rec.id));
        addRef(COLLECTIONS.STAFF_DIRECTORY, String(rec.id));
      }
      if (rec.empId) {
        empIdCandidates.add(String(rec.empId).trim());
        addRef(COLLECTIONS.STAFF_DIRECTORY, String(rec.empId).trim());
      }
      if (rec.employeeId) {
        empIdCandidates.add(String(rec.employeeId).trim());
        addRef(COLLECTIONS.STAFF_DIRECTORY, String(rec.employeeId).trim());
      }
      if (rec.uid) uidCandidates.add(String(rec.uid).trim());
      if (rec.authUid) uidCandidates.add(String(rec.authUid).trim());
      [rec.email, rec.officialEmail, rec.officialWorkEmail, rec.personalEmail, rec.personalEmailAddress].forEach((e) => {
        if (e && String(e).trim()) emailCandidates.add(String(e).trim().toLowerCase());
      });
    });
  }

  // Read target /employees doc directly first (1 getDoc read) so all linked UIDs, empIds, and emails are discovered
  if (employeeId && employeeId.trim()) {
    const cleanEmpDocId = employeeId.trim();
    addRef(COLLECTIONS.EMPLOYEES, cleanEmpDocId);
    addRef(COLLECTIONS.STAFF_DIRECTORY, cleanEmpDocId);
    empIdCandidates.add(cleanEmpDocId);

    try {
      const empSnap = await getDoc(doc(dbInstance, COLLECTIONS.EMPLOYEES, cleanEmpDocId));
      if (empSnap.exists()) {
        const d = empSnap.data();
        if (d.uid) uidCandidates.add(String(d.uid).trim());
        if (d.authUid) uidCandidates.add(String(d.authUid).trim());
        if (d.empId) empIdCandidates.add(String(d.empId).trim());
        if (d.employeeId) empIdCandidates.add(String(d.employeeId).trim());
        [
          d.email,
          d.officialWorkEmail,
          d.workEmail,
          d.officialEmail,
          d.personalEmail,
          d.personalEmailAddress,
          d.authEmail
        ].forEach((e) => {
          if (e && String(e).trim()) emailCandidates.add(String(e).trim().toLowerCase());
        });
      }
    } catch (err) {
      console.warn('[userService] Could not pre-read employee doc before deletion:', err);
    }
  }

  uidCandidates.forEach((uid) => {
    addRef(COLLECTIONS.USERS, uid);
  });

  // Build at most 1-2 compact or() queries instead of 30+ parallel where() queries
  const clauses: ReturnType<typeof where>[] = [];
  emailCandidates.forEach((em) => {
    clauses.push(where('email', '==', em));
    clauses.push(where('personalEmail', '==', em));
  });
  empIdCandidates.forEach((eid) => {
    clauses.push(where('empId', '==', eid));
  });

  if (clauses.length > 0) {
    const queryOrMatches = async (collName: string) => {
      try {
        const coll = collection(dbInstance, collName);
        const q = clauses.length === 1 ? query(coll, clauses[0]) : query(coll, or(...clauses));
        const snap = await getDocs(q);
        snap.forEach((docSnap) => {
          addRef(collName, docSnap.id);
          if (collName === COLLECTIONS.EMPLOYEES) {
            addRef(COLLECTIONS.STAFF_DIRECTORY, docSnap.id);
          }
        });
      } catch (err) {
        console.warn(`[userService] Deletion or() lookup ${collName} warning:`, err);
      }
    };
    await Promise.all([
      queryOrMatches(COLLECTIONS.EMPLOYEES),
      queryOrMatches(COLLECTIONS.USERS)
    ]);
  }

  await Promise.all(
    Array.from(docRefsToDelete.values()).map(async (ref) => {
      try {
        await deleteDoc(ref);
      } catch (err) {
        console.warn(`[userService] Failed deleting ${ref.path}:`, err);
      }
    })
  );
}

export interface StaffDirectoryRecord {
  id: string;
  employeeId: string;
  empId: string;
  name: string;
  email: string;
  role: string;
  assignedRole: string;
  department: string;
  designation: string;
  status: string;
  active: boolean;
  updatedAt: string;
}

/**
 * Builds a strictly stripped /staffDirectory document containing ONLY non-sensitive fields.
 * Never includes salary/basic, PAN, Aadhaar, bank details, phone, address, personal email, or statutory IDs.
 */
export function buildStaffDirectoryPayload(empDocId: string, source: any): StaffDirectoryRecord {
  const cleanId = String(empDocId || source?.employeeId || source?.empId || source?.id || '').trim();
  const cleanEmpId = String(source?.employeeId || source?.empId || cleanId).trim().toUpperCase();
  const cleanEmail = cleanSpreadsheetText(
    source?.email || source?.officialWorkEmail || source?.workEmail || source?.officialEmail || ''
  ).toLowerCase();
  const cleanRole = normalizeEmployeeRole(source?.role || source?.assignedRole || 'employee');
  const cleanAssignedRole = cleanSpreadsheetText(source?.assignedRole || source?.role || cleanRole).toLowerCase() || cleanRole;
  const rawStatus = cleanSpreadsheetText(source?.status || 'active').toLowerCase();
  const status = rawStatus === 'inactive' || rawStatus === 'disabled'
    ? 'inactive'
    : rawStatus === 'on_leave' || rawStatus === 'on leave'
    ? 'on_leave'
    : 'active';
  const active = source?.active !== false && status !== 'inactive';

  return {
    id: cleanId,
    employeeId: cleanEmpId,
    empId: cleanEmpId,
    name: cleanSpreadsheetText(source?.name || source?.displayName || source?.fullName || '') || cleanEmail || 'Staff Member',
    email: cleanEmail,
    role: cleanRole,
    assignedRole: cleanAssignedRole,
    department: cleanSpreadsheetText(source?.department || ''),
    designation: cleanSpreadsheetText(source?.designation || ''),
    status,
    active,
    updatedAt: new Date().toISOString()
  };
}

/**
 * Lightweight Owner-only backfill helper: ensures every record in /employees has an up-to-date
 * stripped entry in /staffDirectory with zero sensitive HR fields.
 * Performs 1 getDocs read and commits only missing/drifted entries in a single writeBatch.
 */
export async function backfillStaffDirectoryFromEmployees(
  dbInstance: Firestore,
  employeeRecords: any[]
): Promise<number> {
  if (!dbInstance || !Array.isArray(employeeRecords) || employeeRecords.length === 0) {
    return 0;
  }

  try {
    const dirSnap = await getDocs(collection(dbInstance, COLLECTIONS.STAFF_DIRECTORY));
    const existingById = new Map<string, any>();
    dirSnap.forEach((docSnap) => {
      existingById.set(docSnap.id, docSnap.data());
    });

    const batch = writeBatch(dbInstance);
    let writeCount = 0;

    for (const emp of employeeRecords) {
      if (!emp) continue;
      const empDocId = String(emp.id || emp.empId || emp.employeeId || '').trim();
      if (!empDocId) continue;

      const desired = buildStaffDirectoryPayload(empDocId, emp);
      if (!desired.email && !desired.name) continue;

      const existing = existingById.get(empDocId);
      const needsWrite =
        !existing ||
        existing.id !== desired.id ||
        existing.employeeId !== desired.employeeId ||
        existing.empId !== desired.empId ||
        existing.name !== desired.name ||
        existing.email !== desired.email ||
        existing.role !== desired.role ||
        existing.assignedRole !== desired.assignedRole ||
        existing.department !== desired.department ||
        existing.designation !== desired.designation ||
        existing.status !== desired.status ||
        existing.active !== desired.active ||
        Object.keys(existing).length !== 12;

      if (needsWrite && writeCount < 450) {
        batch.set(doc(dbInstance, COLLECTIONS.STAFF_DIRECTORY, empDocId), desired);
        writeCount += 1;
      }
    }

    if (writeCount > 0) {
      await batch.commit();
      console.info(`[userService] Backfilled ${writeCount} stripped /staffDirectory record(s).`);
    }
    return writeCount;
  } catch (err) {
    console.warn('[userService] /staffDirectory backfill warning:', err);
    return 0;
  }
}

export interface ClientDirectoryRecord {
  id: string;
  companyName: string;
  name: string;
  city: string;
  location: string;
  status: string;
  updatedAt: string;
}

/**
 * Builds a strictly stripped /clientDirectory document containing ONLY non-sensitive fields.
 * Never includes email, phone, gstin, billingAddress, pricingCategory, or subscriptionPlan.
 */
export function buildClientDirectoryPayload(clientDocId: string, source: any): ClientDirectoryRecord {
  const cleanId = String(clientDocId || source?.id || '').trim();
  const companyName = cleanSpreadsheetText(source?.companyName || source?.name || '') || 'Unknown Company';
  const name = cleanSpreadsheetText(source?.name || source?.companyName || '') || companyName;
  const city = cleanSpreadsheetText(source?.city || source?.location || '');
  const location = cleanSpreadsheetText(source?.location || source?.city || '');
  const status = cleanSpreadsheetText(source?.status || 'approved').toLowerCase() || 'approved';

  return {
    id: cleanId,
    companyName,
    name,
    city,
    location,
    status,
    updatedAt: new Date().toISOString()
  };
}

export async function syncClientDirectoryRecord(
  dbInstance: Firestore,
  clientDocId: string,
  source: any
): Promise<void> {
  if (!dbInstance || !clientDocId) return;
  try {
    const payload = buildClientDirectoryPayload(clientDocId, source);
    await setDoc(doc(dbInstance, COLLECTIONS.CLIENT_DIRECTORY, clientDocId), payload);
  } catch (err) {
    console.warn('[userService] /clientDirectory sync warning:', err);
  }
}

export async function deleteClientDirectoryRecord(
  dbInstance: Firestore,
  clientDocId: string
): Promise<void> {
  if (!dbInstance || !clientDocId) return;
  try {
    await deleteDoc(doc(dbInstance, COLLECTIONS.CLIENT_DIRECTORY, clientDocId));
  } catch (err) {
    console.warn('[userService] /clientDirectory delete warning:', err);
  }
}

/**
 * Lightweight Owner-only backfill helper: ensures every record in /clients has an up-to-date
 * stripped entry in /clientDirectory with zero sensitive commercial or contact fields.
 */
export async function backfillClientDirectoryFromClients(
  dbInstance: Firestore,
  clientRecords: any[]
): Promise<number> {
  if (!dbInstance || !Array.isArray(clientRecords) || clientRecords.length === 0) {
    return 0;
  }

  try {
    const dirSnap = await getDocs(collection(dbInstance, COLLECTIONS.CLIENT_DIRECTORY));
    const existingById = new Map<string, any>();
    dirSnap.forEach((docSnap) => {
      existingById.set(docSnap.id, docSnap.data());
    });

    const batch = writeBatch(dbInstance);
    let writeCount = 0;

    for (const c of clientRecords) {
      if (!c) continue;
      const clientDocId = String(c.id || '').trim();
      if (!clientDocId) continue;

      const desired = buildClientDirectoryPayload(clientDocId, c);
      const existing = existingById.get(clientDocId);
      const needsWrite =
        !existing ||
        existing.id !== desired.id ||
        existing.companyName !== desired.companyName ||
        existing.name !== desired.name ||
        existing.city !== desired.city ||
        existing.location !== desired.location ||
        existing.status !== desired.status ||
        Object.keys(existing).length !== 7;

      if (needsWrite && writeCount < 450) {
        batch.set(doc(dbInstance, COLLECTIONS.CLIENT_DIRECTORY, clientDocId), desired);
        writeCount += 1;
      }
    }

    if (writeCount > 0) {
      await batch.commit();
      console.info(`[userService] Backfilled ${writeCount} stripped /clientDirectory record(s).`);
    }
    return writeCount;
  } catch (err) {
    console.warn('[userService] /clientDirectory backfill warning:', err);
    return 0;
  }
}

export const OWNER_FALLBACK_NAME = 'Solarithm Owner';
export const OWNER_FALLBACK_EMAIL = 'connect@solarithmdesign.com';

export interface LinkedClientRecord {
  id: string;
  name: string;
  raw: any;
}

export interface LinkedProjectRecord {
  id: string;
  srNo: string;
  projectName: string;
  role: 'sales' | 'designer' | 'both';
  matchedTopLevelDesigner: boolean;
  raw: any;
}

export interface EmployeeLinkedRecords {
  clients: LinkedClientRecord[];
  salesProjects: LinkedProjectRecord[];
  designerProjects: LinkedProjectRecord[];
  allMatchedProjects: LinkedProjectRecord[];
}

export interface ReassignEmployeeParams {
  employee: any;
  linkedRecords: EmployeeLinkedRecords;
  replacementDesigner: { name: string; email: string };
  actorEmail: string;
  ownerName?: string;
  ownerEmail?: string;
}

export interface ReassignEmployeeResult {
  updatedClients: Array<{ id: string; patch: Record<string, any> }>;
  updatedProjects: Array<{ id: string; patch: Record<string, any> }>;
  counts: {
    clientsTransferred: number;
    salesProjectsTransferred: number;
    designerProjectsReassigned: number;
    totalProjectsUpdated: number;
  };
}

interface IdentityMatchers {
  emails: Set<string>;
  empIds: Set<string>;
  names: Set<string>;
}

function normalizeMatchToken(val: unknown): string {
  if (typeof val !== 'string' && typeof val !== 'number') return '';
  return String(val).trim().replace(/\s+/g, ' ').toLowerCase();
}

function buildEmployeeIdentityMatchers(employee: any): IdentityMatchers {
  const emails = new Set<string>();
  const empIds = new Set<string>();
  const names = new Set<string>();

  if (!employee) return { emails, empIds, names };

  [
    employee.email,
    employee.officialWorkEmail,
    employee.workEmail,
    employee.officialEmail,
    employee.personalEmail,
    employee.personalEmailAddress,
    employee.authEmail
  ].forEach((val) => {
    const clean = normalizeMatchToken(val);
    if (clean) emails.add(clean);
  });

  [employee.empId, employee.employeeId].forEach((val) => {
    const clean = normalizeMatchToken(val);
    if (clean) empIds.add(clean);
  });

  [employee.name, employee.displayName, employee.fullName, employee.employeeName].forEach((val) => {
    const clean = normalizeMatchToken(val);
    if (clean && clean.length >= 3) names.add(clean);
  });

  return { emails, empIds, names };
}

function valueMatchesEmployee(val: unknown, matchers: IdentityMatchers): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === 'string' || typeof val === 'number') {
    const token = normalizeMatchToken(val);
    if (!token) return false;
    return matchers.emails.has(token) || matchers.empIds.has(token) || matchers.names.has(token);
  }
  if (typeof val === 'object' && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    return [
      obj.email,
      obj.designerEmail,
      obj.assignedDesignerEmail,
      obj.designerName,
      obj.assignedDesignerName,
      obj.name,
      obj.assignedDesigner,
      obj.designer,
      obj.employeeId,
      obj.designerEmployeeId,
      obj.designerId
    ].some((fieldVal) => valueMatchesEmployee(fieldVal, matchers));
  }
  return false;
}

function formatProjectSrNoLite(p: any): string {
  const sr = p?.srNo ?? p?.serialNo ?? p?.projectCode ?? p?.code;
  if (sr !== undefined && sr !== null && String(sr).trim() !== '') {
    return String(sr).trim();
  }
  if (p?.id) {
    return String(p.id).slice(0, 8).toUpperCase();
  }
  return '—';
}

function doesProjectMatchSales(proj: any, matchers: IdentityMatchers): boolean {
  return [
    proj?.salesPersonEmail,
    proj?.salesEmail,
    proj?.assignedSales,
    proj?.salesPersonName,
    proj?.salesPerson,
    proj?.salesExecutive,
    proj?.salesRep
  ].some((val) => valueMatchesEmployee(val, matchers));
}

function doesProjectMatchTopLevelDesigner(proj: any, matchers: IdentityMatchers): boolean {
  return [
    proj?.designerEmail,
    proj?.designer_email,
    proj?.designerName,
    proj?.assignedDesigner,
    proj?.designer,
    proj?.designerEmployeeId,
    proj?.designerId
  ].some((val) => valueMatchesEmployee(val, matchers));
}

function doesAssignedScopesMatch(assignedScopes: any, matchers: IdentityMatchers): boolean {
  if (!assignedScopes || typeof assignedScopes !== 'object' || Array.isArray(assignedScopes)) {
    return false;
  }
  return Object.values(assignedScopes).some((val) => valueMatchesEmployee(val, matchers));
}

function doesModulesMatch(modules: any, matchers: IdentityMatchers): boolean {
  if (!Array.isArray(modules)) return false;
  return modules.some((mod) => {
    if (!mod || typeof mod !== 'object') return false;
    return [
      mod.assignedDesignerEmail,
      mod.designerEmail,
      mod.assignedDesignerName,
      mod.designerName,
      mod.assignedDesigner,
      mod.designer,
      mod.designerEmployeeId,
      mod.designerId
    ].some((val) => valueMatchesEmployee(val, matchers));
  });
}

/**
 * Scans Clients and Projects (preferring live Firestore reads with cache fallback)
 * to identify every record linked to an employee being deleted.
 */
export async function findEmployeeLinkedRecords(
  dbInstance: Firestore,
  employee: any,
  cachedClients: any[] = [],
  cachedProjects: any[] = []
): Promise<EmployeeLinkedRecords> {
  const matchers = buildEmployeeIdentityMatchers(employee);

  let clientDocs: any[] = cachedClients;
  let projectDocs: any[] = cachedProjects;

  try {
    const snap = await getDocs(collection(dbInstance, COLLECTIONS.CLIENTS));
    clientDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('[userService] Failed live clients scan, using cached clients:', err);
  }

  try {
    const snap = await getDocs(collection(dbInstance, COLLECTIONS.PROJECTS));
    projectDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('[userService] Failed live projects scan, using cached projects:', err);
  }

  const seenClients = new Set<string>();
  const matchedClients: LinkedClientRecord[] = [];
  for (const c of clientDocs) {
    if (!c || !c.id || seenClients.has(c.id)) continue;
    const isMatch = [
      c.salesPersonEmail,
      c.salesEmail,
      c.assignedSales,
      c.salesPersonName,
      c.salesPerson,
      c.registeredBy,
      c.registeredByEmail
    ].some((val) => valueMatchesEmployee(val, matchers));
    if (isMatch) {
      seenClients.add(c.id);
      matchedClients.push({
        id: c.id,
        name: String(c.companyName || c.clientName || c.name || c.id).trim(),
        raw: c
      });
    }
  }

  const seenProjects = new Set<string>();
  const salesProjects: LinkedProjectRecord[] = [];
  const designerProjects: LinkedProjectRecord[] = [];
  const allMatchedProjects: LinkedProjectRecord[] = [];

  for (const p of projectDocs) {
    if (!p || !p.id || seenProjects.has(p.id)) continue;
    const salesMatch = doesProjectMatchSales(p, matchers);
    const topDesignerMatch = doesProjectMatchTopLevelDesigner(p, matchers);
    const scopesMatch = doesAssignedScopesMatch(p.assignedScopes, matchers);
    const modulesMatch = doesModulesMatch(p.modules, matchers);
    const designerMatch = topDesignerMatch || scopesMatch || modulesMatch;

    if (!salesMatch && !designerMatch) continue;
    seenProjects.add(p.id);

    const record: LinkedProjectRecord = {
      id: p.id,
      srNo: formatProjectSrNoLite(p),
      projectName: String(p.projectName || p.name || p.clientName || 'Untitled Project').trim(),
      role: salesMatch && designerMatch ? 'both' : salesMatch ? 'sales' : 'designer',
      matchedTopLevelDesigner: topDesignerMatch,
      raw: p
    };

    allMatchedProjects.push(record);
    if (salesMatch) salesProjects.push(record);
    if (designerMatch) designerProjects.push(record);
  }

  return {
    clients: matchedClients,
    salesProjects,
    designerProjects,
    allMatchedProjects
  };
}

/**
 * Transfers linked Clients and Sales Projects to Solarithm Owner and reassigns
 * linked Designer Projects (including assignedScopes and modules[]) in chunked
 * Firestore batches (<= 450 operations per batch), then logs the transfer to /auditLogs.
 */
export async function reassignEmployeeRecordsAndLog(
  dbInstance: Firestore,
  params: ReassignEmployeeParams
): Promise<ReassignEmployeeResult> {
  const {
    employee,
    linkedRecords,
    replacementDesigner,
    actorEmail,
    ownerName = OWNER_FALLBACK_NAME,
    ownerEmail = OWNER_FALLBACK_EMAIL
  } = params;

  const repName = String(replacementDesigner?.name || ownerName).trim() || ownerName;
  const repEmail = String(replacementDesigner?.email || ownerEmail).trim().toLowerCase() || ownerEmail;
  const matchers = buildEmployeeIdentityMatchers(employee);
  const nowIso = new Date().toISOString();

  const updatedClients: Array<{ id: string; patch: Record<string, any> }> = [];
  const updatedProjects: Array<{ id: string; patch: Record<string, any> }> = [];

  const MAX_OPS_PER_BATCH = 450;
  let currentBatch = writeBatch(dbInstance);
  let opCount = 0;

  const commitBatchIfFull = async (force = false) => {
    if (opCount === 0) return;
    if (force || opCount >= MAX_OPS_PER_BATCH) {
      await currentBatch.commit();
      currentBatch = writeBatch(dbInstance);
      opCount = 0;
    }
  };

  // 1. Transfer Clients to Solarithm Owner
  for (const clientRec of linkedRecords.clients) {
    const patch: Record<string, any> = {
      salesPersonName: ownerName,
      salesPerson: ownerName,
      salesPersonEmail: ownerEmail,
      updatedAt: nowIso
    };
    const raw = clientRec.raw || {};
    if (valueMatchesEmployee(raw.salesEmail, matchers)) patch.salesEmail = ownerEmail;
    if (valueMatchesEmployee(raw.assignedSales, matchers)) patch.assignedSales = ownerEmail;
    if (valueMatchesEmployee(raw.registeredByEmail, matchers)) patch.registeredByEmail = ownerEmail;
    if (valueMatchesEmployee(raw.registeredBy, matchers)) {
      patch.registeredBy = String(raw.registeredBy || '').includes('@') ? ownerEmail : ownerName;
    }

    currentBatch.update(doc(dbInstance, COLLECTIONS.CLIENTS, clientRec.id), sanitizeFirestorePayload(patch));
    updatedClients.push({ id: clientRec.id, patch });
    opCount += 1;
    await commitBatchIfFull();
  }

  // 2. Transfer Sales & Designer Projects
  for (const projRec of linkedRecords.allMatchedProjects) {
    const raw = projRec.raw || {};
    const patch: Record<string, any> = { updatedAt: nowIso };
    let hasChanges = false;

    if (projRec.role === 'sales' || projRec.role === 'both') {
      patch.salesPersonName = ownerName;
      patch.salesPerson = ownerName;
      patch.salesPersonEmail = ownerEmail;
      if (valueMatchesEmployee(raw.salesEmail, matchers)) patch.salesEmail = ownerEmail;
      if (valueMatchesEmployee(raw.assignedSales, matchers)) patch.assignedSales = ownerEmail;
      if (valueMatchesEmployee(raw.salesExecutive, matchers)) patch.salesExecutive = ownerName;
      if (valueMatchesEmployee(raw.salesRep, matchers)) patch.salesRep = ownerName;
      hasChanges = true;
    }

    if (projRec.role === 'designer' || projRec.role === 'both') {
      if (projRec.matchedTopLevelDesigner) {
        patch.designerName = repName;
        patch.designerEmail = repEmail;
        patch.assignedDesigner = repEmail;
        if (valueMatchesEmployee(raw.designer, matchers)) {
          patch.designer = String(raw.designer || '').includes('@') ? repEmail : repName;
        }
        if (valueMatchesEmployee(raw.designer_email, matchers)) patch.designer_email = repEmail;
        if (valueMatchesEmployee(raw.designerEmployeeId, matchers)) patch.designerEmployeeId = '';
        if (valueMatchesEmployee(raw.designerId, matchers)) patch.designerId = '';
        hasChanges = true;
      }

      if (raw.assignedScopes && typeof raw.assignedScopes === 'object' && !Array.isArray(raw.assignedScopes)) {
        let scopeChanged = false;
        const nextScopes: Record<string, any> = { ...raw.assignedScopes };
        for (const [scopeKey, scopeVal] of Object.entries(raw.assignedScopes)) {
          if (!valueMatchesEmployee(scopeVal, matchers)) continue;
          scopeChanged = true;
          if (typeof scopeVal === 'string') {
            nextScopes[scopeKey] = scopeVal.includes('@') ? repEmail : repName;
          } else if (scopeVal && typeof scopeVal === 'object' && !Array.isArray(scopeVal)) {
            const sv: Record<string, any> = { ...(scopeVal as Record<string, any>) };
            if (valueMatchesEmployee(sv.email, matchers)) sv.email = repEmail;
            if (valueMatchesEmployee(sv.designerEmail, matchers)) sv.designerEmail = repEmail;
            if (valueMatchesEmployee(sv.assignedDesignerEmail, matchers)) sv.assignedDesignerEmail = repEmail;
            if (valueMatchesEmployee(sv.designerName, matchers)) sv.designerName = repName;
            if (valueMatchesEmployee(sv.assignedDesignerName, matchers)) sv.assignedDesignerName = repName;
            if (valueMatchesEmployee(sv.name, matchers)) sv.name = repName;
            if (valueMatchesEmployee(sv.assignedDesigner, matchers)) {
              sv.assignedDesigner = String(sv.assignedDesigner || '').includes('@') ? repEmail : repName;
            }
            if (valueMatchesEmployee(sv.designer, matchers)) {
              sv.designer = String(sv.designer || '').includes('@') ? repEmail : repName;
            }
            nextScopes[scopeKey] = sv;
          }
        }
        if (scopeChanged) {
          patch.assignedScopes = nextScopes;
          hasChanges = true;
        }
      }

      if (Array.isArray(raw.modules)) {
        let modulesChanged = false;
        const nextModules = raw.modules.map((mod: any) => {
          if (!mod || typeof mod !== 'object') return mod;
          const matchesMod = [
            mod.assignedDesignerEmail,
            mod.designerEmail,
            mod.assignedDesignerName,
            mod.designerName,
            mod.assignedDesigner,
            mod.designer,
            mod.designerEmployeeId,
            mod.designerId
          ].some((v) => valueMatchesEmployee(v, matchers));
          if (!matchesMod) return mod;

          modulesChanged = true;
          const nextMod: Record<string, any> = { ...mod };
          if ('assignedDesignerEmail' in nextMod || valueMatchesEmployee(nextMod.assignedDesignerEmail, matchers)) {
            nextMod.assignedDesignerEmail = repEmail;
          }
          if (valueMatchesEmployee(nextMod.designerEmail, matchers)) nextMod.designerEmail = repEmail;
          if ('assignedDesignerName' in nextMod || valueMatchesEmployee(nextMod.assignedDesignerName, matchers)) {
            nextMod.assignedDesignerName = repName;
          }
          if (valueMatchesEmployee(nextMod.designerName, matchers)) nextMod.designerName = repName;
          if (valueMatchesEmployee(nextMod.assignedDesigner, matchers)) {
            nextMod.assignedDesigner = String(nextMod.assignedDesigner || '').includes('@') ? repEmail : repName;
          }
          if (valueMatchesEmployee(nextMod.designer, matchers)) {
            nextMod.designer = String(nextMod.designer || '').includes('@') ? repEmail : repName;
          }
          if (valueMatchesEmployee(nextMod.designerEmployeeId, matchers)) nextMod.designerEmployeeId = '';
          if (valueMatchesEmployee(nextMod.designerId, matchers)) nextMod.designerId = '';
          return nextMod;
        });
        if (modulesChanged) {
          patch.modules = nextModules;
          hasChanges = true;
        }
      }
    }

    if (!hasChanges) continue;

    currentBatch.update(doc(dbInstance, COLLECTIONS.PROJECTS, projRec.id), sanitizeFirestorePayload(patch));
    updatedProjects.push({ id: projRec.id, patch });
    opCount += 1;
    await commitBatchIfFull();
  }

  await commitBatchIfFull(true);

  const counts = {
    clientsTransferred: updatedClients.length,
    salesProjectsTransferred: linkedRecords.salesProjects.length,
    designerProjectsReassigned: linkedRecords.designerProjects.length,
    totalProjectsUpdated: updatedProjects.length
  };

  try {
    await addDoc(collection(dbInstance, COLLECTIONS.AUDIT_LOGS), {
      action: 'EMPLOYEE_DELETED_AND_REASSIGNED',
      target: employee?.empId || employee?.employeeId || employee?.id || employee?.email || 'unknown',
      actor: actorEmail || ownerEmail,
      timestamp: nowIso,
      details: {
        deletedEmployeeName: employee?.name || '',
        deletedEmployeeEmail: employee?.email || '',
        deletedEmployeeId: employee?.empId || employee?.employeeId || '',
        ownerTransferTarget: { name: ownerName, email: ownerEmail },
        designerReplacementTarget: { name: repName, email: repEmail },
        counts
      }
    });
  } catch (err) {
    console.warn('[userService] Failed writing reassignment audit log:', err);
  }

  return {
    updatedClients,
    updatedProjects,
    counts
  };
}
