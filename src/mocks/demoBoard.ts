import type { Board, Entry } from '@/lib/bbApi';

/** 尚未連接 Google 試算表時，前台顯示的示範名單（唯讀，僅供預覽畫面） */
const DEMO_SETTINGS = {
  event_title: '週四夜間籃球團',
  event_location: '汐止北峰國小運動場 2F',
  event_time_text: '每週四 18:00 - 20:00',
  capacity: 20,
  waitlist_enabled: true,
  waitlist_limit: 10,
  open_weekday: 1,
  open_time: '12:00',
  close_weekday: 3,
  close_time: '18:00',
  paused_week: null,
  company_priority: 12,
};

const DEMO_PEOPLE: { name: string; phone: string; isCompany: boolean }[] = [
  { name: '陳冠宇', phone: '0912345678', isCompany: true },
  { name: '林柏宏', phone: '0922334455', isCompany: true },
  { name: '黃俊傑', phone: '0933221100', isCompany: true },
  { name: '張家豪', phone: '0955667788', isCompany: true },
  { name: '吳承恩', phone: '0966112233', isCompany: true },
  { name: '李泓毅', phone: '0977334455', isCompany: true },
  { name: '王奕翔', phone: '0988110022', isCompany: true },
  { name: '劉俊緯', phone: '0911223344', isCompany: true },
  { name: '蔡孟哲', phone: '0925667788', isCompany: true },
  { name: '許睿霖', phone: '0933889900', isCompany: true },
  { name: '鄭凱文', phone: '0956112299', isCompany: true },
  { name: '謝宗翰', phone: '0967445588', isCompany: true },
  { name: '周子豪', phone: '0977001199', isCompany: false },
  { name: '徐立宇', phone: '0988220044', isCompany: false },
  { name: '高翊庭', phone: '0910335577', isCompany: false },
  { name: '楊博宇', phone: '0928446633', isCompany: false },
  { name: '方品硯', phone: '0935998877', isCompany: false },
  { name: '洪聖傑', phone: '0953887766', isCompany: false },
  { name: '邱柏翰', phone: '0966223311', isCompany: false },
  { name: '廖冠廷', phone: '0979664455', isCompany: false },
  { name: '簡志豪', phone: '0988554411', isCompany: false },
  { name: '杜明軒', phone: '0912663399', isCompany: false },
];

function demoWeekKey(): string {
  const t = new Date(Date.now() + 8 * 3600 * 1000);
  const iso = (t.getUTCDay() + 6) % 7;
  const monday = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - iso * 86400000;
  const d = new Date(monday);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function demoBoard(): Board {
  const now = Date.now();
  const entries: Entry[] = DEMO_PEOPLE.map((p, i) => ({
    id: `demo-${i + 1}`,
    name: p.name,
    phone: `${p.phone.slice(0, 4)}***${p.phone.slice(-3)}`,
    created_at: new Date(now - (DEMO_PEOPLE.length - i) * 47 * 60000).toISOString(),
    is_company: p.isCompany,
    position: i + 1,
  }));

  return {
    settings: DEMO_SETTINGS,
    window: {
      now,
      weekKey: demoWeekKey(),
      openAt: now - 6 * 3600 * 1000,
      closeAt: now + 30 * 3600 * 1000,
      nextOpenAt: now + 6 * 86400000,
      state: 'open',
    },
    confirmed: entries.slice(0, DEMO_SETTINGS.capacity),
    waitlist: entries.slice(DEMO_SETTINGS.capacity),
    cancelledCount: 2,
  };
}

export default demoBoard;