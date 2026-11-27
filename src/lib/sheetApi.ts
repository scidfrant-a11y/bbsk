/**
 * 與 Google 試算表後端（Apps Script 網路應用程式）溝通的唯一通道。
 *
 * 所有名單資料都存在你自己的 Google 試算表裡：
 *   - 前台（查名單、報名、查詢、取消）與後台（登入、設定、名單管理）
 *     全部透過同一支 Apps Script 服務處理。
 *
 * 送出的請求刻意使用 text/plain，避免瀏覽器對 Apps Script 發出 CORS 預檢（OPTIONS）請求。
 */

/** 你的 Apps Script 網路應用程式網址（部署 → 管理部署作業 裡那一組） */
export const APPS_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbxZYfurQdVv1Euv9LFUd1r5iP-SqhDQ0ebqSxzcOSRAxyeRDZyU1VJr57QSenjk_oKV/exec';

export const NOT_READY_MESSAGE = '尚未設定 Google 試算表後端網址';

/** 後端網址是否已設定 */
export const isSheetReady = (): boolean => Boolean(APPS_SCRIPT_URL);

interface ApiEnvelope {
  error?: string;
  [key: string]: unknown;
}

/**
 * 呼叫名單後端。
 * 後端回傳 { error } 時直接拋出，讓畫面顯示後端給的中文訊息。
 */
export async function sheetCall<T>(body: Record<string, unknown>): Promise<T> {
  if (!isSheetReady()) throw new Error(NOT_READY_MESSAGE);

  let res: Response;
  try {
    res = await fetch(APPS_SCRIPT_URL, {
      method: 'POST',
      cache: 'no-store',
      redirect: 'follow',
      // 用 text/plain 送出，避免瀏覽器先發 CORS 預檢請求（Apps Script 不支援 OPTIONS）
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('無法連線到 Google 試算表後端，請確認網路連線後再試');
  }

  const raw = await res.text();
  let data: ApiEnvelope | null = null;
  try {
    data = raw ? (JSON.parse(raw) as ApiEnvelope) : null;
  } catch {
    throw new Error('Google 試算表後端回應格式錯誤，請確認已重新部署最新版本');
  }

  if (data && typeof data.error === 'string' && data.error) throw new Error(data.error);
  if (!res.ok) throw new Error(`Google 試算表後端連線失敗（${res.status}）`);

  return data as T;
}