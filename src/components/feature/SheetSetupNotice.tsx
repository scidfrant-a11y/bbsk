import { isSheetReady } from '@/lib/sheetApi';

/** 尚未連接名單後端時，在頁面頂端顯示的提示條 */
export default function SheetSetupNotice() {
  if (isSheetReady()) return null;

  return (
    <div className="bg-accent-100 border-b border-accent-200">
      <div className="max-w-6xl mx-auto px-4 md:px-8 py-2.5 flex items-start sm:items-center gap-2.5">
        <span className="w-5 h-5 shrink-0 flex items-center justify-center text-accent-800 mt-0.5 sm:mt-0">
          <i className="ri-information-line text-base" />
        </span>
        <p className="text-xs md:text-sm text-accent-900 leading-relaxed">
          <strong className="font-medium">目前為示範模式</strong>
          ：下方名單為示範資料。後端連線設定完成後，這裡就會顯示即時報名名單。
        </p>
      </div>
    </div>
  );
}