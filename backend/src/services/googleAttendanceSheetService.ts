import { google } from 'googleapis';
import { pool, withTransaction } from '../db/pool';
import { env } from '../config/env';
import { AuthUser } from '../types/express';
import { Readable } from 'stream';
import ExcelJS from 'exceljs';

export interface GoogleSheetSyncResult {
  spreadsheetId: string;
  spreadsheetUrl: string;
  isNew: boolean;
  siteName: string;
  month: string;
  year: string;
  lastSyncedAt: string;
  status: string;
  version: number;
  missingBiometricStaff?: string[];
}

export interface SheetVersion {
  version: number;
  spreadsheetId: string;
  spreadsheetUrl: string;
  note: string | null;
  sentAt: string | null;
  createdAt: string | null;
  lastSyncedAt: string | null;
}

export interface SyncOptions {
  /** Client correction: copy the latest version into v(N+1) instead of updating it. */
  newVersion?: boolean;
  note?: string | null;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function httpError(statusCode: number, message: string) {
  const err: any = new Error(message);
  err.statusCode = statusCode;
  return err;
}

export class GoogleAttendanceSheetService {
  private static tablesInitialized = false;

  public static getEffectiveRedirectUri(): string {
    const directUri = process.env.GOOGLE_REDIRECT_URI || env.GOOGLE_REDIRECT_URI;
    if (directUri && directUri !== 'https://developers.google.com/oauthplayground') {
      return directUri.trim();
    }
    const raw = env.FRONTEND_URL || env.CLIENT_URL || '';
    const origins = raw.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
    const primary =
      origins.find((o) => o.includes('admin.ambeservice.com')) ||
      origins.find((o) => o.startsWith('https://')) ||
      origins[0] ||
      'https://admin.ambeservice.com';
    return `${primary}/api/attendance/google-sheet/callback`;
  }

  public static async ensureTablesExist(): Promise<void> {
    if (this.tablesInitialized) return;
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS public.google_attendance_sheets (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          company_id uuid REFERENCES public.companies(id) ON DELETE CASCADE,
          site_id uuid REFERENCES public.sites(id) ON DELETE CASCADE,
          month text NOT NULL,
          year text NOT NULL,
          spreadsheet_id text NOT NULL,
          spreadsheet_url text NOT NULL,
          template_file_id text,
          sync_status text NOT NULL DEFAULT 'synced',
          last_synced_at timestamptz DEFAULT NOW(),
          last_error text,
          metadata jsonb DEFAULT '{}'::jsonb,
          created_at timestamptz DEFAULT NOW(),
          updated_at timestamptz DEFAULT NOW(),
          CONSTRAINT uq_google_attendance_site_month_year UNIQUE (site_id, month, year)
        );

        CREATE INDEX IF NOT EXISTS idx_google_att_sheets_lookup ON public.google_attendance_sheets(site_id, month, year);

        CREATE TABLE IF NOT EXISTS public.google_integration_tokens (
          id text PRIMARY KEY DEFAULT 'attendance_oauth',
          refresh_token text NOT NULL,
          access_token text,
          expiry_date bigint,
          scope text,
          created_at timestamptz DEFAULT NOW(),
          updated_at timestamptz DEFAULT NOW()
        );
      `);
      // Versioning: one row per version (v1, v2 ... after client corrections). Existing rows become v1.
      await pool.query(`
        ALTER TABLE public.google_attendance_sheets ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1;
        ALTER TABLE public.google_attendance_sheets ADD COLUMN IF NOT EXISTS note text;
        ALTER TABLE public.google_attendance_sheets ADD COLUMN IF NOT EXISTS sent_at timestamptz;
        ALTER TABLE public.google_attendance_sheets ADD COLUMN IF NOT EXISTS created_by uuid;
        ALTER TABLE public.google_attendance_sheets DROP CONSTRAINT IF EXISTS uq_google_attendance_site_month_year;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_google_att_site_month_year_version
          ON public.google_attendance_sheets(site_id, month, year, version);
      `);
      this.tablesInitialized = true;
    } catch (err: any) {
      console.warn('⚠️ Auto-init google_attendance_sheets warning:', err.message);
    }
  }

  private static async assertSiteAccess(siteId: string, user?: AuthUser) {
    const siteRes = await pool.query('SELECT * FROM public.sites WHERE id = $1 LIMIT 1;', [siteId]);
    if (!siteRes.rows?.length) throw httpError(404, 'Site not found');
    const site = siteRes.rows[0];
    const userCompanyId = user?.company_id || user?.companyId;
    if (user && user.role !== 'superadmin' && userCompanyId && site.company_id && site.company_id !== userCompanyId) {
      throw httpError(403, 'Access denied: Unauthorized site access');
    }
    return site;
  }

  private static async latestVersionRow(siteId: string, monthStr: string, yearStr: string) {
    const res = await pool.query(
      `SELECT * FROM public.google_attendance_sheets
       WHERE site_id = $1 AND month = $2 AND year = $3 ORDER BY version DESC LIMIT 1;`,
      [siteId, monthStr, yearStr]
    );
    return res.rows[0] || null;
  }

  /** Walks/creates root/<year>/<MM Month>/<site> and returns the site folder id. */
  private static async ensureFolderPath(drive: any, rootId: string, names: string[]): Promise<string> {
    let parent = rootId;
    for (const name of names) {
      const res = await drive.files.list({
        q: `'${parent}' in parents and name = '${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        fields: 'files(id)',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      });
      const found = res.data.files?.[0]?.id;
      if (found) {
        parent = found;
        continue;
      }
      const created = await drive.files.create({
        requestBody: { name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] },
        fields: 'id',
        supportsAllDrives: true,
      });
      parent = created.data.id!;
    }
    return parent;
  }

  /** All versions for the period, newest first. */
  public static async listVersions(siteId: string, monthStr: string, yearStr: string): Promise<SheetVersion[]> {
    const res = await pool.query(
      `SELECT version, spreadsheet_id, spreadsheet_url, note, sent_at, created_at, last_synced_at
       FROM public.google_attendance_sheets
       WHERE site_id = $1 AND month = $2 AND year = $3 ORDER BY version DESC;`,
      [siteId, monthStr, yearStr]
    );
    const iso = (d: any) => (d ? new Date(d).toISOString() : null);
    return res.rows.map((r: any) => ({
      version: r.version,
      spreadsheetId: r.spreadsheet_id,
      spreadsheetUrl: r.spreadsheet_url,
      note: r.note,
      sentAt: iso(r.sent_at),
      createdAt: iso(r.created_at),
      lastSyncedAt: iso(r.last_synced_at),
    }));
  }

  /** Locks the latest version: no more syncs into it, and its tabs get an edit warning in Google Sheets. */
  public static async markSent(siteId: string, monthStr: string, yearStr: string, user?: AuthUser) {
    await this.ensureTablesExist();
    await this.assertSiteAccess(siteId, user);
    const latest = await this.latestVersionRow(siteId, monthStr, yearStr);
    if (!latest) throw httpError(404, 'No Google Sheet exists for this site and month yet');
    if (latest.sent_at) throw httpError(409, `v${latest.version} is already marked as sent`);

    await pool.query('UPDATE public.google_attendance_sheets SET sent_at = NOW(), updated_at = NOW() WHERE id = $1;', [latest.id]);
    try {
      const { auth } = await this.getAuthClient();
      const sheets = google.sheets({ version: 'v4', auth });
      const meta = await sheets.spreadsheets.get({ spreadsheetId: latest.spreadsheet_id, fields: 'sheets.properties.sheetId' });
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: latest.spreadsheet_id,
        requestBody: {
          requests: (meta.data.sheets || []).map((sh: any) => ({
            addProtectedRange: {
              protectedRange: {
                range: { sheetId: sh.properties.sheetId },
                description: `v${latest.version} sent to client - make a new version for corrections`,
                warningOnly: true,
              },
            },
          })),
        },
      });
    } catch (protErr: any) {
      console.warn('⚠️ Could not protect sent attendance sheet:', protErr.message);
    }
    return this.listVersions(siteId, monthStr, yearStr);
  }

  public static async clearStoredToken(): Promise<void> {
    try {
      await pool.query('DELETE FROM public.google_integration_tokens WHERE id = $1;', ['attendance_oauth']);
      console.log('🧹 Purged invalid Google OAuth token from DB');
    } catch (err: any) {
      console.warn('⚠️ [GoogleAuth] Failed to purge stored token:', err.message);
    }
  }

  /**
   * Resolve an authorized OAuth2 or Service Account client.
   * Priority:
   * 1. Dynamic OAuth token stored in PostgreSQL (public.google_integration_tokens)
   * 2. Environment GOOGLE_REFRESH_TOKEN
   * 3. GCP Service Account JWT (if configured and supported)
   */
  private static async getAuthClient(): Promise<{ auth: any; type: 'oauth' | 'service_account' }> {
    // 1. Check PostgreSQL for stored dynamic OAuth token
    try {
      const tokenRes = await pool.query(
        'SELECT refresh_token FROM public.google_integration_tokens WHERE id = $1 LIMIT 1;',
        ['attendance_oauth']
      );
      if (tokenRes.rows?.[0]?.refresh_token) {
        const oauth2Client = new google.auth.OAuth2(
          env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID,
          env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET,
          this.getEffectiveRedirectUri()
        );
        oauth2Client.setCredentials({ refresh_token: tokenRes.rows[0].refresh_token });
        return { auth: oauth2Client, type: 'oauth' };
      }
    } catch (err: any) {
      console.warn('⚠️ [GoogleAuth] Failed to query google_integration_tokens table:', err.message);
    }

    // 2. Check environment variable GOOGLE_REFRESH_TOKEN
    const envRefreshToken = env.GOOGLE_REFRESH_TOKEN || process.env.GOOGLE_REFRESH_TOKEN;
    const clientId = env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
    const clientSecret = env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;

    if (envRefreshToken && clientId) {
      const oauth2Client = new google.auth.OAuth2(
        clientId,
        clientSecret,
        this.getEffectiveRedirectUri()
      );
      oauth2Client.setCredentials({ refresh_token: envRefreshToken });
      return { auth: oauth2Client, type: 'oauth' };
    }

    // 3. Service Account JWT fallback
    const saEmail = env.GCP_CLIENT_EMAIL || process.env.GCP_CLIENT_EMAIL;
    let saKey = env.GCP_PRIVATE_KEY || process.env.GCP_PRIVATE_KEY;
    if (saEmail && saKey) {
      saKey = saKey.replace(/\\n/g, '\n');
      const jwtClient = new google.auth.JWT({
        email: saEmail,
        key: saKey,
        scopes: [
          'https://www.googleapis.com/auth/drive',
          'https://www.googleapis.com/auth/spreadsheets',
        ],
      });
      return { auth: jwtClient, type: 'service_account' };
    }

    // 4. If OAuth credentials exist but no refresh token is stored, require OAuth authorization
    if (clientId && clientSecret) {
      const err: any = new Error('Google OAuth authorization required. Please connect your Google account.');
      err.code = 'AUTH_REQUIRED';
      throw err;
    }

    throw new Error('Google Drive integration is not configured. OAuth credentials or Service Account required.');
  }

  /**
   * Generates Google OAuth authorization URL for offline access
   */
  public static getAuthUrl(state = ''): string {
    const clientId = env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
    const clientSecret = env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri = this.getEffectiveRedirectUri();

    if (!clientId || !clientSecret) {
      throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured to generate an authorization URL.');
    }

    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
    return oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/drive',
        'https://www.googleapis.com/auth/spreadsheets',
      ],
      state,
    });
  }

  /**
   * Exchanges authorization code for tokens and persists to database
   */
  public static async handleOAuthCallback(code: string): Promise<void> {
    const clientId = env.GOOGLE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
    const clientSecret = env.GOOGLE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;
    const redirectUri = this.getEffectiveRedirectUri();

    const oauth2Client = new google.auth.OAuth2(clientId, clientSecret, redirectUri);
    const { tokens } = await oauth2Client.getToken(code);

    if (!tokens.refresh_token) {
      throw new Error('Google did not return a refresh token. Please re-authorize with prompt=consent.');
    }

    await pool.query(
      `INSERT INTO public.google_integration_tokens (id, refresh_token, access_token, expiry_date, scope, updated_at)
       VALUES ('attendance_oauth', $1, $2, $3, $4, NOW())
       ON CONFLICT (id) DO UPDATE SET
         refresh_token = EXCLUDED.refresh_token,
         access_token = EXCLUDED.access_token,
         expiry_date = EXCLUDED.expiry_date,
         scope = EXCLUDED.scope,
         updated_at = NOW();`,
      [tokens.refresh_token, tokens.access_token || null, tokens.expiry_date || null, tokens.scope || null]
    );
  }

  /**
   * Sheets API requests that reset rows 7..120 (cols B..AN) to a clean grid for `staffCount` two-row
   * employee blocks plus 3 summary rows, show only the month's day columns, and colour statuses by value.
   */
  public static buildLayoutRequests(
    sheetId: number,
    staffCount: number,
    daysInMonth: number,
    tableEndRow: number,
    existingRuleCount: number
  ): any[] {
    const B = 1, E = 5, F = 5, AJ = 36, AN = 40; // 0-based start / exclusive end column indexes
    const grid = (r0: number, r1: number, c0: number, c1: number) =>
      ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
    const solid = { style: 'SOLID', color: { red: 0, green: 0, blue: 0 } };
    const none = { style: 'NONE' };
    const blueText = { red: 0, green: 0, blue: 1 };
    const hdBlue = { red: 0, green: 0.69, blue: 0.94 };
    const req: any[] = [];

    // Drop template conditional rules (delete from the end so indexes stay valid)
    for (let i = existingRuleCount - 1; i >= 0; i--) req.push({ deleteConditionalFormatRule: { sheetId, index: i } });

    req.push({ unmergeCells: { range: grid(6, 120, B, AN) } });
    req.push({ repeatCell: { range: grid(6, 120, B, AN), cell: { userEnteredFormat: {} }, fields: 'userEnteredFormat' } });
    req.push({
      updateBorders: {
        range: grid(6, 120, B, AN),
        top: none, bottom: none, left: none, right: none, innerHorizontal: none, innerVertical: none,
      },
    });

    // Day columns: show 1..daysInMonth, hide the rest
    req.push({
      updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: F, endIndex: AJ },
        properties: { hiddenByUser: false },
        fields: 'hiddenByUser',
      },
    });
    if (daysInMonth < 31) {
      req.push({
        updateDimensionProperties: {
          range: { sheetId, dimension: 'COLUMNS', startIndex: F + daysInMonth, endIndex: AJ },
          properties: { hiddenByUser: true },
          fields: 'hiddenByUser',
        },
      });
    }

    if (staffCount === 0) return req;

    const top = 6, end = tableEndRow; // 0-based first table row, exclusive end
    req.push({
      repeatCell: {
        range: grid(top, end, B, AN),
        cell: { userEnteredFormat: { horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', wrapStrategy: 'WRAP', textFormat: { fontSize: 10 } } },
        fields: 'userEnteredFormat(horizontalAlignment,verticalAlignment,wrapStrategy,textFormat)',
      },
    });
    req.push({
      repeatCell: {
        range: grid(top, end, B, AN), // template is bold throughout
        cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 10 } } },
        fields: 'userEnteredFormat.textFormat',
      },
    });
    req.push({
      repeatCell: {
        range: grid(top, end, AJ, AN),
        cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '0.00' } } },
        fields: 'userEnteredFormat.numberFormat',
      },
    });
    req.push({
      updateBorders: {
        range: grid(top, end, B, AN),
        top: solid, bottom: solid, left: solid, right: solid, innerHorizontal: solid, innerVertical: solid,
      },
    });

    for (let i = 0; i < staffCount; i++) {
      const r0 = top + i * 2;
      req.push({ mergeCells: { range: grid(r0, r0 + 2, B, E), mergeType: 'MERGE_COLUMNS' } }); // SR, code, name, weekly off
      req.push({ mergeCells: { range: grid(r0, r0 + 2, AN - 1, AN), mergeType: 'MERGE_ALL' } }); // TOTAL
    }
    const s0 = top + staffCount * 2;
    req.push({ mergeCells: { range: grid(s0, s0 + 3, B, E), mergeType: 'MERGE_ROWS' } });
    req.push({ mergeCells: { range: grid(s0 + 1, s0 + 3, AJ + 1, AN), mergeType: 'MERGE_ALL' } }); // GOOD DAY
    req.push({
      repeatCell: {
        range: grid(s0 + 1, s0 + 2, F, AJ), // PRESENT STRENGTH row is pink in the template
        cell: { userEnteredFormat: { backgroundColor: { red: 0.96, green: 0.8, blue: 0.8 } } },
        fields: 'userEnteredFormat.backgroundColor',
      },
    });

    // Footer: legend (B:D) and manpower box (R:AB), 2 rows under the table like the template
    const f0 = s0 + 5;
    const fmt = (range: any, f: any) => ({ repeatCell: { range, cell: { userEnteredFormat: f }, fields: 'userEnteredFormat' } });
    const boxed = (range: any) => ({
      updateBorders: { range, top: solid, bottom: solid, left: solid, right: solid, innerHorizontal: solid, innerVertical: solid },
    });
    const bold = { bold: true, fontSize: 10 };
    req.push(fmt(grid(f0, f0 + 6, B, 4), { verticalAlignment: 'MIDDLE', textFormat: bold }));
    req.push(fmt(grid(f0, f0 + 6, B, 2), { horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', textFormat: bold }));
    req.push(fmt(grid(f0 + 1, f0 + 2, B, 2), {
      horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', backgroundColor: { red: 0.8, green: 0.8, blue: 0.8 }, textFormat: { ...bold, foregroundColor: blueText },
    }));
    req.push(fmt(grid(f0 + 2, f0 + 3, B, 2), {
      horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', backgroundColor: hdBlue, textFormat: { ...bold, foregroundColor: { red: 1, green: 1, blue: 1 } },
    }));
    for (let k = 0; k < 6; k++) req.push({ mergeCells: { range: grid(f0 + k, f0 + k + 1, 2, 4), mergeType: 'MERGE_ALL' } });
    req.push(boxed(grid(f0, f0 + 6, B, 4)));

    const R = 17, Y = 24, AA = 26, AC = 28;
    req.push(fmt(grid(f0, f0 + 4, R, AC), { horizontalAlignment: 'CENTER', verticalAlignment: 'MIDDLE', textFormat: bold }));
    req.push({
      repeatCell: {
        range: grid(f0, f0 + 4, AA, AC),
        cell: { userEnteredFormat: { horizontalAlignment: 'RIGHT', numberFormat: { type: 'NUMBER', pattern: '0.00' } } },
        fields: 'userEnteredFormat(horizontalAlignment,numberFormat)',
      },
    });
    for (const k of [0, 2, 3]) req.push({ mergeCells: { range: grid(f0 + k, f0 + k + 1, R, AA), mergeType: 'MERGE_ALL' } });
    req.push({ mergeCells: { range: grid(f0 + 1, f0 + 2, R, Y), mergeType: 'MERGE_ALL' } });
    for (let k = 0; k < 4; k++) req.push({ mergeCells: { range: grid(f0 + k, f0 + k + 1, AA, AC), mergeType: 'MERGE_ALL' } });
    req.push(boxed(grid(f0, f0 + 4, R, AC)));

    const statusRule = (text: string, bg: any, fg: any) => ({
      addConditionalFormatRule: {
        index: 0,
        rule: {
          ranges: [grid(top, s0, F, AJ)],
          booleanRule: {
            condition: { type: 'TEXT_EQ', values: [{ userEnteredValue: text }] },
            format: { backgroundColor: bg, textFormat: { foregroundColor: fg, bold: true } },
          },
        },
      },
    });
    const white = { red: 1, green: 1, blue: 1 };
    req.push(statusRule('W/O', { red: 0.8, green: 0.8, blue: 0.8 }, blueText));
    req.push(statusRule('A', white, { red: 1, green: 0, blue: 0 }));
    req.push(statusRule('HD', hdBlue, white));
    return req;
  }

  /**
   * Helper: Column index to A1 notation letter
   */
  public static getColumnLetter(colIndex1Based: number): string {
    let temp = colIndex1Based;
    let letter = '';
    while (temp > 0) {
      const mod = (temp - 1) % 26;
      letter = String.fromCharCode(65 + mod) + letter;
      temp = Math.floor((temp - mod) / 26);
    }
    return letter;
  }

  /**
   * Helper: Find template file in the attendance folder
   */
  public static async findTemplateFile(drive: any, folderId: string): Promise<{ id: string; name: string; isNative: boolean }> {
    // 1. Check if configured explicitly
    const explicitTemplateId = process.env.GOOGLE_ATTENDANCE_TEMPLATE_SPREADSHEET_ID || env.GOOGLE_ATTENDANCE_TEMPLATE_SPREADSHEET_ID;
    if (explicitTemplateId) {
      try {
        const meta = await drive.files.get({ fileId: explicitTemplateId, fields: 'id, name, mimeType', supportsAllDrives: true });
        return {
          id: meta.data.id!,
          name: meta.data.name!,
          isNative: meta.data.mimeType === 'application/vnd.google-apps.spreadsheet',
        };
      } catch (err: any) {
        console.warn('⚠️ Explicit template ID check failed, falling back to folder search:', err.message);
      }
    }

    // 2. Search folder (and fallback reference folder) excluding generated monthly sheets
    const searchFolders = [folderId, '1F8dSiX-kDjyNnGjWc83rrV8wiTkwJVZf'].filter(Boolean);
    for (const fId of searchFolders) {
      try {
        const res = await drive.files.list({
          q: `'${fId}' in parents and trashed = false`,
          fields: 'files(id, name, mimeType, modifiedTime)',
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        });

        const files = (res.data.files || []).filter((f: any) => !f.name?.startsWith('Attendance -'));

        // Prioritize native Google Sheet master template first
        const preferredNative = files.find((f: any) => {
          const n = (f.name || '').toLowerCase();
          const matches =
            n.includes('template') ||
            n.includes('ajmera september') ||
            n.includes('ambe_attendance') ||
            n.includes('master');
          return matches && f.mimeType === 'application/vnd.google-apps.spreadsheet';
        });
        if (preferredNative) {
          return { id: preferredNative.id!, name: preferredNative.name!, isNative: true };
        }

        // Then look for matching XLSX master template files
        const preferredXlsx = files.find((f: any) => {
          const n = (f.name || '').toLowerCase();
          return (
            n.includes('template') ||
            n.includes('ajmera september') ||
            n.includes('ambe_attendance') ||
            n.includes('master')
          );
        });

        if (preferredXlsx) {
          return {
            id: preferredXlsx.id!,
            name: preferredXlsx.name!,
            isNative: preferredXlsx.mimeType === 'application/vnd.google-apps.spreadsheet',
          };
        }

        // Native Google Sheet that is not an output file
        const nativeSheet = files.find((f: any) => f.mimeType === 'application/vnd.google-apps.spreadsheet');
        if (nativeSheet) {
          return { id: nativeSheet.id!, name: nativeSheet.name!, isNative: true };
        }

        // XLSX template file
        const xlsxFile = files.find((f: any) =>
          f.mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
          f.name?.endsWith('.xlsx')
        );
        if (xlsxFile) {
          return { id: xlsxFile.id!, name: xlsxFile.name!, isNative: false };
        }
      } catch (fErr: any) {
        console.warn(`⚠️ Search in folder ${fId} warning:`, fErr.message);
      }
    }

    throw new Error(`No attendance template found in Google Drive folders (${searchFolders.join(', ')})`);
  }

  /**
   * Fast DB-only lookup to check if a spreadsheet is already registered for this site/period.
   * Does NOT call Google APIs and never throws 500 on passive page view.
   */
  public static async getExistingSpreadsheet(
    siteId: string,
    monthStr: string,
    yearStr: string,
    user?: AuthUser
  ): Promise<{
    spreadsheetId: string;
    spreadsheetUrl: string;
    lastSyncedAt?: string;
    status?: string;
    version: number;
    sentAt: string | null;
    versions: SheetVersion[];
  } | null> {
    try {
      await this.ensureTablesExist();

      const siteRes = await pool.query('SELECT company_id FROM public.sites WHERE id = $1 LIMIT 1;', [siteId]);
      if (!siteRes.rows || siteRes.rows.length === 0) {
        return null;
      }
      const site = siteRes.rows[0];

      const userCompanyId = user?.company_id || user?.companyId;
      if (user && user.role !== 'superadmin' && userCompanyId && site.company_id && site.company_id !== userCompanyId) {
        return null;
      }

      const row = await this.latestVersionRow(siteId, monthStr, yearStr);
      if (row) {
        return {
          spreadsheetId: row.spreadsheet_id,
          spreadsheetUrl: row.spreadsheet_url,
          lastSyncedAt: row.last_synced_at ? new Date(row.last_synced_at).toISOString() : undefined,
          status: row.sync_status,
          version: row.version,
          sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null,
          versions: await this.listVersions(siteId, monthStr, yearStr),
        };
      }

      return null;
    } catch (err: any) {
      console.warn('⚠️ getExistingSpreadsheet safe fallback to null:', err.message);
      return null;
    }
  }

  /**
   * Returns the spreadsheet to sync into. Default: the latest version (refused once it was sent to the
   * client). With opts.newVersion: copies the latest version (or the template) into v(N+1).
   * Files live in <root>/<year>/<MM Month>/<site>/"<site> - <Mon YYYY> - vN (DD-MM-YYYY)".
   */
  public static async getOrCreateSpreadsheet(
    siteId: string,
    monthStr: string,
    yearStr: string,
    user?: AuthUser,
    opts: SyncOptions = {}
  ): Promise<{ id: string; spreadsheetId: string; spreadsheetUrl: string; isNew: boolean; templateFileId: string; version: number }> {
    await this.ensureTablesExist();
    const site = await this.assertSiteAccess(siteId, user);

    const { auth } = await this.getAuthClient();
    const drive = google.drive({ version: 'v3', auth });
    const rootFolderId = process.env.DRIVE_ATTENDANCE_FOLDER_ID || '13-QiXNmxhFrvS3GCzfPU4U_4EcO4VhzS';

    let latest = await this.latestVersionRow(siteId, monthStr, yearStr);
    let latestFileOk = false;
    if (latest) {
      try {
        const f = await drive.files.get({ fileId: latest.spreadsheet_id, fields: 'id, trashed', supportsAllDrives: true });
        latestFileOk = !f.data.trashed;
      } catch (checkErr: any) {
        if (checkErr.code !== 404 && checkErr.status !== 404) throw checkErr;
      }
    }

    if (latest && !opts.newVersion) {
      if (latest.sent_at) {
        throw httpError(409, `v${latest.version} was sent to the client and is locked. Create a new version for corrections.`);
      }
      if (latestFileOk) {
        return {
          id: latest.id,
          spreadsheetId: latest.spreadsheet_id,
          spreadsheetUrl: latest.spreadsheet_url,
          isNew: false,
          templateFileId: latest.template_file_id || '',
          version: latest.version,
        };
      }
      // Draft file deleted in Drive: recreate the same version number from the template
      await pool.query('DELETE FROM public.google_attendance_sheets WHERE id = $1;', [latest.id]);
      latest = null;
    }

    const version = latest ? latest.version + 1 : 1;
    const monthNum = parseInt(monthStr, 10);
    const monthName = MONTH_NAMES[monthNum - 1] || monthStr;
    const cleanSiteName = (site.site_name || site.name || 'Site').trim().replace(/[\\/]/g, '-');
    const today = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }).replace(/\//g, '-');
    const sheetTitle = `${cleanSiteName} - ${monthName.slice(0, 3)} ${yearStr} - v${version} (${today})`;
    const folderId = await this.ensureFolderPath(drive, rootFolderId, [
      yearStr,
      `${String(monthNum).padStart(2, '0')} ${monthName}`,
      cleanSiteName,
    ]);

    // A correction starts from the previous version so manual edits (approved manpower etc.) carry over.
    const template = latest && latestFileOk
      ? { id: latest.spreadsheet_id, name: 'previous version', isNative: true }
      : await this.findTemplateFile(drive, rootFolderId);

    let createdId: string;
    let webViewLink: string;
    if (template.isNative) {
      const copyRes = await drive.files.copy({
        fileId: template.id,
        requestBody: { name: sheetTitle, parents: [folderId] },
        fields: 'id, webViewLink',
        supportsAllDrives: true,
      });
      createdId = copyRes.data.id!;
      webViewLink = copyRes.data.webViewLink || `https://docs.google.com/spreadsheets/d/${createdId}/edit`;
    } else {
      // Convert / import XLSX template into a native Google Sheet
      const xlsxBuffer = await drive.files.get(
        { fileId: template.id, alt: 'media', supportsAllDrives: true },
        { responseType: 'arraybuffer' }
      );
      const createRes = await drive.files.create({
        requestBody: { name: sheetTitle, mimeType: 'application/vnd.google-apps.spreadsheet', parents: [folderId] },
        media: {
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          body: Readable.from(Buffer.from(xlsxBuffer.data as ArrayBuffer)),
        },
        fields: 'id, webViewLink',
        supportsAllDrives: true,
      });
      createdId = createRes.data.id!;
      webViewLink = createRes.data.webViewLink || `https://docs.google.com/spreadsheets/d/${createdId}/edit`;
    }

    if (template.name === 'previous version') {
      // The copy inherits v(N-1)'s "sent" edit warnings; the new version is a draft again.
      try {
        const sheets = google.sheets({ version: 'v4', auth });
        const meta = await sheets.spreadsheets.get({ spreadsheetId: createdId, fields: 'sheets.protectedRanges.protectedRangeId' });
        const ids = (meta.data.sheets || []).flatMap((sh: any) => (sh.protectedRanges || []).map((pr: any) => pr.protectedRangeId));
        if (ids.length) {
          await sheets.spreadsheets.batchUpdate({
            spreadsheetId: createdId,
            requestBody: { requests: ids.map((protectedRangeId: number) => ({ deleteProtectedRange: { protectedRangeId } })) },
          });
        }
      } catch (protErr: any) {
        console.warn('⚠️ Could not clear inherited protection:', protErr.message);
      }
    }

    const insertRes = await pool.query(
      `INSERT INTO public.google_attendance_sheets (
         company_id, site_id, month, year, version, note, created_by,
         spreadsheet_id, spreadsheet_url, template_file_id, sync_status, last_synced_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', NOW())
       RETURNING id;`,
      [
        site.company_id || null, siteId, monthStr, yearStr, version, opts.note?.trim() || null,
        user?.id || null, createdId, webViewLink, template.id,
      ]
    );

    return {
      id: insertRes.rows[0].id,
      spreadsheetId: createdId,
      spreadsheetUrl: webViewLink,
      isNew: true,
      templateFileId: template.id,
      version,
    };
  }

  /**
   * Synchronize attendance database records into the Google Sheet
   */
  public static async syncAttendanceData(
    siteId: string,
    month: string | number,
    year: string | number,
    user?: AuthUser,
    opts: SyncOptions = {}
  ): Promise<GoogleSheetSyncResult> {
    const monthStr = String(month);
    const yearStr = String(year);
    const monthNum = parseInt(monthStr, 10);
    const yearNum = parseInt(yearStr, 10);

    // 1. Get or create persistent spreadsheet
    const { id: sheetRowId, spreadsheetId, spreadsheetUrl, isNew, version } = await this.getOrCreateSpreadsheet(
      siteId,
      monthStr,
      yearStr,
      user,
      opts
    );

    const { auth } = await this.getAuthClient();
    const sheets = google.sheets({ version: 'v4', auth });

    // 2. Fetch site & company
    const siteRes = await pool.query('SELECT * FROM public.sites WHERE id = $1 LIMIT 1;', [siteId]);
    const site = siteRes.rows[0];

    let companyName = 'AMBE SERVICE FACILITY PVT. LTD.';
    if (site?.company_id) {
      const compRes = await pool.query('SELECT name FROM public.companies WHERE id = $1 LIMIT 1;', [site.company_id]);
      if (compRes.rows?.[0]?.name) {
        companyName = compRes.rows[0].name;
      }
    }
    const siteName = (site?.site_name || site?.name || 'Site').trim();

    // 3. Fetch active staff members for this site
    const staffRes = await pool.query(
      `SELECT id, biometric_code, employee_name, weekly_off, designation
       FROM public.staff
       WHERE site_id = $1 AND (status IS NULL OR status NOT IN ('Deleted', 'Stopped'))
         -- Match the attendance grid: inactive staff only appear up to the month they left
         AND (status IS DISTINCT FROM 'Inactive' OR (left_date IS NOT NULL AND left_date >= make_date($2, $3, 1)))
       ORDER BY designation ASC, employee_name ASC;`,
      [siteId, yearNum, monthNum]
    );
    const staffList = staffRes.rows || [];

    // Track any missing biometric codes for reporting
    const missingBiometricStaff: string[] = [];
    for (const emp of staffList) {
      if (!emp.biometric_code || emp.biometric_code.trim() === '') {
        missingBiometricStaff.push(emp.employee_name || emp.id);
      }
    }

    // 4. Fetch attendance records for the month with canonical date string
    const mPadded = String(monthNum).padStart(2, '0');
    const startDate = `${yearNum}-${mPadded}-01`;
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();
    const endDate = `${yearNum}-${mPadded}-${String(daysInMonth).padStart(2, '0')}`;

    const recRes = await pool.query(
      `SELECT staff_id, record_date::text AS record_date, status, shift_type, in_time, out_time, duration_hours
       FROM public.attendance_records
       WHERE site_id = $1 AND record_date >= $2 AND record_date <= $3;`,
      [siteId, startDate, endDate]
    );

    // Build separated attendance lookups: staffId -> Map(dayNumber -> status)
    const regularMap = new Map<string, Map<number, string>>();
    const overtimeMap = new Map<string, Map<number, string>>();

    for (const r of recRes.rows || []) {
      const sId = r.staff_id;
      const rawDate = String(r.record_date).split('T')[0].split(' ')[0];
      const d = parseInt(rawDate.split('-')[2], 10);
      if (!isNaN(d)) {
        const isOvertime = r.shift_type === 'overtime';
        const targetMap = isOvertime ? overtimeMap : regularMap;
        if (!targetMap.has(sId)) {
          targetMap.set(sId, new Map());
        }
        targetMap.get(sId)!.set(d, r.status);
      }
    }

    // 5. Inspect spreadsheet metadata to choose the correct site worksheet
    const metaRes = await sheets.spreadsheets.get({ spreadsheetId });
    const sheetsList = metaRes.data.sheets || [];

    const normSite = siteName.toLowerCase().replace(/[^a-z0-9]/g, '');

    // Select matching sheet tab (e.g. GREENFINITY, MANHATTAN, HK, etc.)
    let targetSheet = sheetsList.find((s: any) => {
      const title = (s.properties?.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      return title.includes(normSite) || (normSite.length > 3 && normSite.includes(title));
    });

    if (!targetSheet && normSite.includes('greenfinity')) {
      targetSheet = sheetsList.find((s: any) => {
        const title = (s.properties?.title || '').toLowerCase();
        return title.includes('greenfinity');
      });
    }

    if (!targetSheet && (normSite.includes('manhattan') || normSite.includes('hk'))) {
      targetSheet = sheetsList.find((s: any) => {
        const title = (s.properties?.title || '').toLowerCase();
        return title.includes('hk') || title.includes('manhattan');
      });
    }

    if (!targetSheet) {
      targetSheet = sheetsList[0];
    }

    const targetSheetTitle = targetSheet?.properties?.title || 'Sheet1';
    const targetSheetId = targetSheet?.properties?.sheetId || 0;

    // 6. CLEAR STALE TEMPLATE DATA in dynamic range before writing fresh data
    try {
      await sheets.spreadsheets.values.clear({
        spreadsheetId,
        range: `'${targetSheetTitle}'!B7:AN120`,
      });
    } catch (clearErr: any) {
      console.warn('⚠️ Clear range warning:', clearErr.message);
    }

    // 6b. Rebuild table structure. The copied template keeps its own merges, static colours and hidden
    // day columns from the month it was made for; without this the new month's data lands in the wrong layout.
    const tableEndRow = staffList.length > 0 ? 7 + staffList.length * 2 + 2 : 6; // last summary row (1-based)
    try {
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
          requests: this.buildLayoutRequests(
            targetSheetId,
            staffList.length,
            daysInMonth,
            tableEndRow,
            (targetSheet?.conditionalFormats || []).length
          ),
        },
      });
    } catch (layoutErr: any) {
      console.warn('⚠️ Attendance layout reset warning:', layoutErr.message);
    }

    // 7. Build batch value updates
    const monthName = new Date(yearNum, monthNum - 1, 1).toLocaleString('default', { month: 'long' });
    const valueUpdates: Array<{ range: string; values: any[][] }> = [];

    // Top headers (Rows 2, 3, 4)
    valueUpdates.push({
      range: `'${targetSheetTitle}'!B2:D2`,
      values: [[companyName, '', '']],
    });
    valueUpdates.push({
      range: `'${targetSheetTitle}'!B3:D3`,
      values: [[`SITE - ${siteName.toUpperCase()}`, '', '']],
    });
    valueUpdates.push({
      range: `'${targetSheetTitle}'!B4:D4`,
      values: [[`ATTENDANCE FOR THE MONTH OF ${monthName.toUpperCase()}-${yearNum}`, '', '']],
    });

    // Day numbers (Row 5, Cols F to AJ)
    const dayNumbersRow: any[] = [];
    for (let d = 1; d <= 31; d++) {
      dayNumbersRow.push(d <= daysInMonth ? d : '');
    }
    valueUpdates.push({
      range: `'${targetSheetTitle}'!F5:AJ5`,
      values: [dayNumbersRow],
    });

    // Weekdays (Row 6, Cols F to AJ)
    const weekdaysRow: any[] = [];
    const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    for (let d = 1; d <= 31; d++) {
      if (d <= daysInMonth) {
        const dt = new Date(yearNum, monthNum - 1, d);
        weekdaysRow.push(DAY_NAMES[dt.getDay()]);
      } else {
        weekdaysRow.push('');
      }
    }
    valueUpdates.push({
      range: `'${targetSheetTitle}'!F6:AJ6`,
      values: [weekdaysRow],
    });

    // 8. Employee rows (Starting row 7, exactly 2 rows per employee)
    for (let i = 0; i < staffList.length; i++) {
      const emp = staffList[i];
      const r = 7 + (i * 2);
      const sr = i + 1;
      const empRegMap = regularMap.get(emp.id) || new Map<number, string>();
      const empOtMap = overtimeMap.get(emp.id) || new Map<number, string>();

      const offDays = (emp.weekly_off || 'Sunday')
        .toLowerCase()
        .split(/[,/&]+/)
        .map((s: string) => s.trim().slice(0, 3));

      const isWeeklyOffForDay = (d: number): boolean => {
        if (!emp.weekly_off || emp.weekly_off === 'None') return false;
        const dt = new Date(yearNum, monthNum - 1, d);
        const dayName = DAY_NAMES[dt.getDay()].toLowerCase().slice(0, 3);
        return offDays.includes(dayName);
      };

      // Attendance values for Days 1 to 31 (Regular shift: row r)
      const dayValues: any[] = [];
      // Overtime values for Days 1 to 31 (Overtime shift: row r+1)
      const otValues: any[] = [];

      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const isWo = isWeeklyOffForDay(d);
          const rawStatus = empRegMap.get(d);
          let finalStatus = rawStatus;

          if (isWo) {
            if (!rawStatus || rawStatus === 'A') {
              finalStatus = 'W/O';
            } else if (rawStatus === 'P' || rawStatus === 'WOP') {
              finalStatus = 'W/O';
            }
          }

          dayValues.push(finalStatus || '');

          const rawOt = empOtMap.get(d);
          const workedOff = isWo && (rawStatus === 'P' || rawStatus === 'WOP');
          // Second row only ever shows P: overtime records saved as WOP are a worked weekly off
          otValues.push(rawOt === 'WOP' ? 'P' : rawOt || (workedOff ? 'P' : ''));
        } else {
          dayValues.push('');
          otValues.push('');
        }
      }

      // Metadata (Cols B to E) on row r
      valueUpdates.push({
        range: `'${targetSheetTitle}'!B${r}:E${r}`,
        values: [[sr, emp.biometric_code || '', emp.employee_name || '', emp.weekly_off || 'Sunday']],
      });

      // Regular shift attendance cells (Cols F to AJ)
      valueUpdates.push({
        range: `'${targetSheetTitle}'!F${r}:AJ${r}`,
        values: [dayValues],
      });

      // Regular shift summary formulas (Cols AK to AN)
      valueUpdates.push({
        range: `'${targetSheetTitle}'!AK${r}:AN${r}`,
        values: [[
          `=COUNTIF(F${r}:AJ${r},"P")+COUNTIF(F${r}:AJ${r},"WOP")`,
          `=COUNTIF(F${r}:AJ${r},"W/O")+COUNTIF(F${r}:AJ${r},"WO")`,
          `=COUNTIF(F${r}:AJ${r},"HD")`,
          `=AK${r}+AL${r}+(AM${r}*0.5)+AK${r + 1}`,
        ]],
      });

      // Overtime shift attendance cells (Cols F to AJ on row r+1)
      valueUpdates.push({
        range: `'${targetSheetTitle}'!F${r + 1}:AJ${r + 1}`,
        values: [otValues],
      });

      // Overtime present count (Col AK on row r+1)
      valueUpdates.push({
        range: `'${targetSheetTitle}'!AK${r + 1}:AM${r + 1}`,
        values: [[`=COUNTIF(F${r + 1}:AJ${r + 1},"P")`, '-', '-']],
      });
    }

    // 9. Summary Rows (Positioned directly under the final employee block)
    const lastEmpRow = staffList.length > 0 ? 7 + (staffList.length * 2) - 1 : 6;
    const s1 = lastEmpRow + 1; // WEEKLY OFF
    const s2 = s1 + 1;         // PRESENT STRENGTH
    const s3 = s2 + 1;         // TOTAL STRENGTH

    if (staffList.length > 0) {
      // Summary Row 1: WEEKLY OFF
      const s1Cols: any[] = [];
      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const colL = GoogleAttendanceSheetService.getColumnLetter(5 + d);
          s1Cols.push(`=COUNTIF(${colL}7:${colL}${lastEmpRow},"W/O")+COUNTIF(${colL}7:${colL}${lastEmpRow},"WO")`);
        } else {
          s1Cols.push('');
        }
      }

      valueUpdates.push({
        range: `'${targetSheetTitle}'!B${s1}`,
        values: [['WEEKLY OFF']],
      });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!F${s1}:AJ${s1}`,
        values: [s1Cols],
      });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!AK${s1}:AN${s1}`,
        values: [[
          `=SUM(AK7:AK${lastEmpRow})`,
          `=SUM(AL7:AL${lastEmpRow})`,
          '-',
          `=SUM(AN7:AN${lastEmpRow})`,
        ]],
      });

      // Summary Row 2: PRESENT STRENGTH
      const s2Cols: any[] = [];
      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const colL = GoogleAttendanceSheetService.getColumnLetter(5 + d);
          // Attendance rows only (7, 9, 11...): the P under a W/O is the same person, already in WEEKLY OFF
          const rng = `${colL}7:${colL}${lastEmpRow}`;
          s2Cols.push(`=SUMPRODUCT((MOD(ROW(${rng}),2)=1)*(${rng}="P"))+SUMPRODUCT((MOD(ROW(${rng}),2)=1)*(${rng}="HD"))*0.5`);
        } else {
          s2Cols.push('');
        }
      }

      valueUpdates.push({
        range: `'${targetSheetTitle}'!B${s2}`,
        values: [['PRESENT STRENGTH']],
      });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!F${s2}:AJ${s2}`,
        values: [s2Cols],
      });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!AK${s2}:AN${s2}`,
        values: [[`=SUM(F${s2}:AJ${s2})`, 'GOOD DAY', '', '']],
      });

      // Summary Row 3: TOTAL STRENGTH
      const s3Cols: any[] = [];
      for (let d = 1; d <= 31; d++) {
        if (d <= daysInMonth) {
          const colL = GoogleAttendanceSheetService.getColumnLetter(5 + d);
          s3Cols.push(`=${colL}${s1}+${colL}${s2}`);
        } else {
          s3Cols.push('');
        }
      }

      valueUpdates.push({
        range: `'${targetSheetTitle}'!B${s3}`,
        values: [['TOTAL STRENGTH']],
      });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!F${s3}:AJ${s3}`,
        values: [s3Cols],
      });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!AK${s3}:AN${s3}`,
        values: [[`=SUM(F${s3}:AJ${s3})`, '', '', '']],
      });

      // Footer legend + manpower box (formatted in buildLayoutRequests at the same rows)
      const f1 = s3 + 3;
      valueUpdates.push({
        range: `'${targetSheetTitle}'!B${f1}:C${f1 + 5}`,
        values: [
          ['N/J', 'NEW JOINING'],
          ['W/O', 'WEEKLY OFF'],
          ['HD', 'HOLIDAY'],
          ['H/F', 'IN BIOMETRIC MISSING'],
          ['H/F', 'OUT BIOMETRIC MISSING'],
          ['', 'IN & OUT BIOMETRIC MISS'],
        ],
      });
      valueUpdates.push({ range: `'${targetSheetTitle}'!R${f1}`, values: [['JANITORS']] });
      valueUpdates.push({ range: `'${targetSheetTitle}'!AA${f1}`, values: [[`=AN${s1}`]] });
      valueUpdates.push({
        range: `'${targetSheetTitle}'!R${f1 + 1}:AA${f1 + 1}`,
        values: [['Monthly Approved Manpower', '', '', '', '', '', '', staffList.length, daysInMonth, `=Y${f1 + 1}*Z${f1 + 1}`]],
      });
      valueUpdates.push({ range: `'${targetSheetTitle}'!R${f1 + 2}`, values: [['(Excess)/Shortage Manpower']] });
      valueUpdates.push({ range: `'${targetSheetTitle}'!AA${f1 + 2}`, values: [[`=AA${f1 + 1}-AA${f1}`]] });
      valueUpdates.push({ range: `'${targetSheetTitle}'!R${f1 + 3}`, values: [['Monthly %']] });
      valueUpdates.push({ range: `'${targetSheetTitle}'!AA${f1 + 3}`, values: [[`=IFERROR(AA${f1}/AA${f1 + 1}*100,"-")`]] });
    }

    // 10. Execute batch value updates
    try {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId,
        requestBody: {
          valueInputOption: 'USER_ENTERED',
          data: valueUpdates,
        },
      });

      // 11. Format weekdays vertical rotation & row heights
      try {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: {
            requests: [
              // Row 6 (0-indexed 5) Weekdays vertical text rotation
              {
                repeatCell: {
                  range: {
                    sheetId: targetSheetId,
                    startRowIndex: 5,
                    endRowIndex: 6,
                    startColumnIndex: 5,
                    endColumnIndex: 36,
                  },
                  cell: {
                    userEnteredFormat: {
                      // angle 90 turns the word sideways; vertical:true stacks letters ("S a t")
                      textRotation: { angle: 90 },
                      horizontalAlignment: 'CENTER',
                      verticalAlignment: 'MIDDLE',
                    },
                  },
                  fields: 'userEnteredFormat(textRotation,horizontalAlignment,verticalAlignment)',
                },
              },
              // Header labels sideways like the template: Biometric Code, Weekly Off, TOTAL PRESENT DAYS, WEEKLY OFF, HD, TOTAL DAYS
              ...[[2, 3], [4, 5], [36, 40]].map(([c0, c1]) => ({
                repeatCell: {
                  range: { sheetId: targetSheetId, startRowIndex: 4, endRowIndex: 6, startColumnIndex: c0, endColumnIndex: c1 },
                  cell: {
                    userEnteredFormat: {
                      textRotation: { angle: 90 },
                      horizontalAlignment: 'CENTER',
                      verticalAlignment: 'MIDDLE',
                      wrapStrategy: 'WRAP',
                      textFormat: { bold: true },
                    },
                  },
                  fields: 'userEnteredFormat(textRotation,horizontalAlignment,verticalAlignment,wrapStrategy,textFormat.bold)',
                },
              })),
              // Narrow columns now that their headers are sideways
              ...[[2, 3, 45], [4, 5, 60], [36, 39, 50], [39, 40, 70]].map(([c0, c1, px]) => ({
                updateDimensionProperties: {
                  range: { sheetId: targetSheetId, dimension: 'COLUMNS', startIndex: c0, endIndex: c1 },
                  properties: { pixelSize: px },
                  fields: 'pixelSize',
                },
              })),
              // Tab named for this site and month instead of the template's ("Updated SEPTEMBER_HK")
              {
                updateSheetProperties: {
                  properties: {
                    sheetId: targetSheetId,
                    title: `${siteName} ${monthName} ${yearNum}`.replace(/[^A-Za-z0-9 _-]/g, '').slice(0, 90),
                  },
                  fields: 'title',
                },
              },
              // Row 6 tall enough for "Wednesday" / "TOTAL PRESENT DAYS" turned sideways
              {
                updateDimensionProperties: {
                  range: {
                    sheetId: targetSheetId,
                    dimension: 'ROWS',
                    startIndex: 5,
                    endIndex: 6,
                  },
                  properties: { pixelSize: 110 },
                  fields: 'pixelSize',
                },
              },
            ],
          },
        });
      } catch (fmtErr: any) {
        console.warn('⚠️ Weekdays text rotation format warning:', fmtErr.message);
      }

      // 12. Update sync status in DB
      await pool.query(
        `UPDATE public.google_attendance_sheets
         SET sync_status = 'synced', last_synced_at = NOW(), last_error = NULL, updated_at = NOW()
         WHERE id = $1;`,
        [sheetRowId]
      );

      return {
        spreadsheetId,
        spreadsheetUrl,
        isNew,
        siteName,
        month: monthStr,
        year: yearStr,
        lastSyncedAt: new Date().toISOString(),
        status: 'synced',
        version,
        missingBiometricStaff: missingBiometricStaff.length > 0 ? missingBiometricStaff : undefined,
      };
    } catch (apiErr: any) {
      const safeErrorMsg = (apiErr.message || 'Unknown Google Sheets API error')
        .replace(/(Bearer\s+)[A-Za-z0-9_.-]+/gi, '$1[REDACTED]')
        .replace(/key=[A-Za-z0-9_.-]+/gi, 'key=[REDACTED]');

      await pool.query(
        `UPDATE public.google_attendance_sheets
         SET sync_status = 'failed', last_error = $1, updated_at = NOW()
         WHERE id = $2;`,
        [safeErrorMsg, sheetRowId]
      );

      throw apiErr;
    }
  }
}
