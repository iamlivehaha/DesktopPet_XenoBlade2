'use strict';
// 冒险系统：等级 / 经验 / 金币 / 装备背包 / 商店 / 副本练级掉落。
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const RARITIES = {
  common: { name: '普通', color: '#8b98a5', mult: 1, weight: 60 },
  uncommon: { name: '精良', color: '#4f9a62', mult: 1.45, weight: 25 },
  rare: { name: '稀有', color: '#3f74c8', mult: 2.1, weight: 10 },
  epic: { name: '史诗', color: '#9255bd', mult: 3.1, weight: 4 },
  legendary: { name: '传说', color: '#cf9427', mult: 4.8, weight: 1 },
};
const RARITY_ORDER = ['common', 'uncommon', 'rare', 'epic', 'legendary'];
const SLOTS = { weapon: '武器', armor: '护甲', accessory: '饰品', ring: '戒指', bracelet: '手环' };
const SLOT_KEYS = Object.keys(SLOTS);
const BASE_NAMES = {
  weapon: ['练习短剑', '旅行者之刃', '微光细剑', '银月长剑', '破晓圣剑'],
  armor: ['粗布衣', '皮质护甲', '锁子甲', '秘银铠甲', '星辰战铠'],
  accessory: ['玻璃护符', '幸运硬币', '月光坠饰', '古代指环', '誓约之冠'],
  ring: ['木纹指环', '银线指环', '符文指环', '月华指环', '誓约指环'],
  bracelet: ['布艺手环', '皮质手环', '铭文手环', '星辉手环', '传承手环'],
};
// 成长属性：升级时按概率增长，新饰品（戒指/手环）可提升某属性的增长概率或增长点数
const GROWTH_KEYS = ['hp', 'atk', 'def', 'luck'];
const GROWTH_LABELS = { hp: '生命', atk: '攻击', def: '防御', luck: '幸运' };
// 基础成长为按比例增长并存成长点数；chance 为每级触发概率，base 为基础增长点
const GROWTH_RULES = {
  hp: { chance: 1, base: 6 },
  atk: { chance: 0.6, base: 1 },
  def: { chance: 0.55, base: 1 },
  luck: { chance: 0.45, base: 1 },
};
const MAX_LEVEL = 200;
const LEVEL_STEP = 10;
// 20 个 Tier 各一套独立地区主题：关卡名 / Boss / 专属敌人均不重复，归入 5 个章节
const CHAPTERS = ['第一章·起源之境', '第二章·失落文明', '第三章·幽界回响', '第四章·星界秘境', '第五章·终焉之战'];
const DUNGEON_THEMES = [
  { name: '翠影林道', desc: '晨雾缭绕的精灵古林', boss: '翠影林主', bossIcon: 'boss-forest', chapter: 0,
    enemies: [{ name: '林间史莱姆', icon: 'slime' }, { name: '藤蔓哥布林', icon: 'goblin' }, { name: '苔藓小妖', icon: 'imp' }, { name: '翠翼晶蛾', icon: 'crystal-moth' }] },
  { name: '晶辉洞窟', desc: '水晶簇拥的幽深洞窟', boss: '晶辉晶王', bossIcon: 'boss-crystal', chapter: 0,
    enemies: [{ name: '晶簇史莱姆', icon: 'slime' }, { name: '岩晶守卫', icon: 'golem' }, { name: '洞窟小妖', icon: 'imp' }, { name: '晶辉晶蛾', icon: 'crystal-moth' }] },
  { name: '落日沙海', desc: '黄沙漫天的远古沙海', boss: '沙海蝎王', bossIcon: 'boss-ruins', chapter: 0,
    enemies: [{ name: '沙丘史莱姆', icon: 'slime' }, { name: '沙岩傀儡', icon: 'golem' }, { name: '沙漠哥布林', icon: 'goblin' }, { name: '沙晶晶蛾', icon: 'crystal-moth' }] },
  { name: '霜寒雪原', desc: '冰封千里的苍茫雪原', boss: '霜雪女王', bossIcon: 'boss-crystal', chapter: 0,
    enemies: [{ name: '冰晶史莱姆', icon: 'slime' }, { name: '霜岩巨人', icon: 'golem' }, { name: '雪原小妖', icon: 'imp' }, { name: '霜晶晶蛾', icon: 'crystal-moth' }] },
  { name: '古代遗迹', desc: '藤蔓缠绕的失落神殿', boss: '遗迹守护者', bossIcon: 'boss-ruins', chapter: 1,
    enemies: [{ name: '遗迹傀儡', icon: 'puppet' }, { name: '石卫兵', icon: 'golem' }, { name: '符文小妖', icon: 'imp' }, { name: '遗迹机偶', icon: 'astral-sentinel' }] },
  { name: '迷雾沼泽', desc: '毒瘴弥漫的幽暗湿地', boss: '沼泽巫妖', bossIcon: 'boss-forest', chapter: 1,
    enemies: [{ name: '沼泽史莱姆', icon: 'slime' }, { name: '毒藤哥布林', icon: 'goblin' }, { name: '瘴气小妖', icon: 'imp' }, { name: '毒雾镰影', icon: 'wraith' }] },
  { name: '熔岩裂谷', desc: '岩浆奔涌的火山裂谷', boss: '熔岩领主', bossIcon: 'boss-abyss', chapter: 1,
    enemies: [{ name: '熔岩史莱姆', icon: 'slime' }, { name: '岩浆巨人', icon: 'golem' }, { name: '火焰小妖', icon: 'imp' }, { name: '熔火岩兽', icon: 'magma-beast' }] },
  { name: '苍穹浮岛', desc: '云海之上的悬浮群岛', boss: '苍穹巨鸟', bossIcon: 'boss-crystal', chapter: 1,
    enemies: [{ name: '云絮史莱姆', icon: 'slime' }, { name: '浮空傀儡', icon: 'puppet' }, { name: '风灵小妖', icon: 'imp' }, { name: '浮空机偶', icon: 'astral-sentinel' }] },
  { name: '幽冥墓园', desc: '亡者安眠的寂静墓园', boss: '冥界守墓人', bossIcon: 'boss-ruins', chapter: 2,
    enemies: [{ name: '墓园史莱姆', icon: 'slime' }, { name: '骸骨傀儡', icon: 'puppet' }, { name: '幽魂小妖', icon: 'imp' }, { name: '墓园镰影', icon: 'wraith' }] },
  { name: '深海龙宫', desc: '瑰丽深邃的海底龙宫', boss: '深海龙王', bossIcon: 'boss-crystal', chapter: 2,
    enemies: [{ name: '深海史莱姆', icon: 'slime' }, { name: '珊瑚巨人', icon: 'golem' }, { name: '海妖小怪', icon: 'imp' }, { name: '海渊晶蛾', icon: 'crystal-moth' }] },
  { name: '翡翠竹林', desc: '青翠欲滴的幽篁竹海', boss: '竹林剑客', bossIcon: 'boss-forest', chapter: 2,
    enemies: [{ name: '竹叶史莱姆', icon: 'slime' }, { name: '竹灵哥布林', icon: 'goblin' }, { name: '竹影小妖', icon: 'imp' }, { name: '竹灵岩兽', icon: 'magma-beast' }] },
  { name: '机械要塞', desc: '齿轮轰鸣的钢铁要塞', boss: '要塞统帅', bossIcon: 'boss-ruins', chapter: 2,
    enemies: [{ name: '机油史莱姆', icon: 'slime' }, { name: '钢铁傀儡', icon: 'puppet' }, { name: '齿轮卫兵', icon: 'golem' }, { name: '齿轮机偶', icon: 'astral-sentinel' }] },
  { name: '星陨荒原', desc: '陨石遍地的荒芜平原', boss: '陨星巨兽', bossIcon: 'boss-abyss', chapter: 3,
    enemies: [{ name: '星尘史莱姆', icon: 'slime' }, { name: '陨石巨人', icon: 'golem' }, { name: '荒原小妖', icon: 'imp' }, { name: '陨星岩兽', icon: 'magma-beast' }] },
  { name: '时之回廊', desc: '时光错乱的破碎回廊', boss: '时空守望者', bossIcon: 'boss-crystal', chapter: 3,
    enemies: [{ name: '时光史莱姆', icon: 'slime' }, { name: '时钟傀儡', icon: 'puppet' }, { name: '幻影小妖', icon: 'imp' }, { name: '时轨机偶', icon: 'astral-sentinel' }] },
  { name: '混沌裂隙', desc: '虚空撕开的混沌裂隙', boss: '混沌之主', bossIcon: 'boss-abyss', chapter: 3,
    enemies: [{ name: '混沌史莱姆', icon: 'slime' }, { name: '虚空傀儡', icon: 'puppet' }, { name: '裂隙小妖', icon: 'imp' }, { name: '虚空镰影', icon: 'wraith' }] },
  { name: '神圣殿堂', desc: '圣光普照的至高殿堂', boss: '殿堂大祭司', bossIcon: 'boss-ruins', chapter: 3,
    enemies: [{ name: '圣光史莱姆', icon: 'slime' }, { name: '圣殿骑士', icon: 'golem' }, { name: '光明小妖', icon: 'imp' }, { name: '圣辉机偶', icon: 'astral-sentinel' }] },
  { name: '血月峡谷', desc: '血月高悬的险峻峡谷', boss: '血月狼王', bossIcon: 'boss-abyss', chapter: 4,
    enemies: [{ name: '血月史莱姆', icon: 'slime' }, { name: '血岩巨人', icon: 'golem' }, { name: '峡谷哥布林', icon: 'goblin' }, { name: '血月镰影', icon: 'wraith' }] },
  { name: '永夜迷宫', desc: '永无天日的幽暗迷宫', boss: '永夜女王', bossIcon: 'boss-abyss', chapter: 4,
    enemies: [{ name: '暗影史莱姆', icon: 'slime' }, { name: '迷宫傀儡', icon: 'puppet' }, { name: '夜行小妖', icon: 'imp' }, { name: '永夜晶蛾', icon: 'crystal-moth' }] },
  { name: '深渊魔域', desc: '魔气翻涌的深渊魔域', boss: '深渊领主', bossIcon: 'boss-abyss', chapter: 4,
    enemies: [{ name: '深渊史莱姆', icon: 'slime' }, { name: '魔岩巨人', icon: 'golem' }, { name: '深渊小鬼', icon: 'imp' }, { name: '深渊镰影', icon: 'wraith' }] },
  { name: '终焉王座', desc: '万物终结的黑暗王座', boss: '终焉之王', bossIcon: 'boss-abyss', chapter: 4,
    enemies: [{ name: '终焉史莱姆', icon: 'slime' }, { name: '终焉傀儡', icon: 'puppet' }, { name: '末日小妖', icon: 'imp' }, { name: '终焉机偶', icon: 'astral-sentinel' }] },
];
const tierLabel = index => `Tier ${Math.max(1, Math.floor(Number(index) || 0) + 1)}`;
const expToNext = level => Math.round(60 * Math.pow(Math.max(1, level), 1.6));
const DUNGEONS = Array.from({ length: MAX_LEVEL / LEVEL_STEP }, (_, i) => {
  const segment = i + 1, theme = DUNGEON_THEMES[i];
  const minLevel = i * LEVEL_STEP + 1;
  const need = expToNext(minLevel);
  const goldBase = Math.max(24, Math.round(24 * Math.pow(1.22, i)));
  return {
    id: `dungeon-${segment}`, name: theme.name,
    desc: `${theme.desc} · Lv.${minLevel}-${minLevel + 9} 分段`,
    minLevel, maxLevel: minLevel + 9, tier: i, boss: theme.boss,
    bossIcon: theme.bossIcon, chapter: theme.chapter, chapterName: CHAPTERS[theme.chapter],
    enemies: theme.enemies.map(e => ({ ...e })),
    duration: 10000 + i * 1200,
    fee: Math.max(5, Math.round(goldBase * 1.25 * 0.12 / 5) * 5),
    exp: [Math.round(need * 0.22), Math.round(need * 0.36)],
    gold: [goldBase, Math.round(goldBase * 1.5)],
    drop: 0.25 + i * 0.005, boost: Math.min(4, Math.floor(i / 5)),
  };
});
const MONSTERS = [
  { name: '游荡史莱姆', icon: 'slime' }, { name: '暗影小怪', icon: 'imp' },
  { name: '林间哥布林', icon: 'goblin' }, { name: '晶簇守卫', icon: 'golem' },
  { name: '遗迹傀儡', icon: 'puppet' }, { name: '游荡晶蛾', icon: 'crystal-moth' },
  { name: '熔核岩兽', icon: 'magma-beast' }, { name: '飘泊镰影', icon: 'wraith' },
  { name: '星轨机偶', icon: 'astral-sentinel' },
];
const ENEMY_NAMES = MONSTERS.map(m => m.name);
const BOSS_ICONS = ['boss-forest', 'boss-crystal', 'boss-ruins', 'boss-abyss'];
const BOSS_NAMES = DUNGEON_THEMES.map(t => t.boss);
const ITEM_KINDS = { equipment: '装备', potion: '药水', food: '食物', fun: '娱乐' };
const CONSUMABLES = [
  { uid: 'potion-tiny', name: '微光药剂', kind: 'potion', rarity: 'common', levelReq: 1, price: 15, effect: { energy: 18, mood: 2, hp: 12 } },
  { uid: 'potion-glow', name: '晶辉药剂', kind: 'potion', rarity: 'uncommon', levelReq: 11, price: 40, effect: { energy: 32, mood: 5, hp: 28 } },
  { uid: 'potion-star', name: '星辰秘药', kind: 'potion', rarity: 'rare', levelReq: 41, price: 95, effect: { energy: 55, mood: 10, hp: 50 } },
  { uid: 'food-bread', name: '热腾面包', kind: 'food', rarity: 'common', levelReq: 1, price: 12, effect: { satiety: 22, mood: 3 } },
  { uid: 'food-tea', name: '芳香红茶', kind: 'food', rarity: 'uncommon', levelReq: 11, price: 35, effect: { satiety: 14, mood: 12 } },
  { uid: 'food-feast', name: 'Sky 宴席', kind: 'food', rarity: 'rare', levelReq: 61, price: 110, effect: { satiety: 45, mood: 20 } },
  { uid: 'fun-ball', name: '弹力绒球', kind: 'fun', rarity: 'common', levelReq: 1, price: 10, effect: { mood: 18, energy: -4 } },
  { uid: 'fun-book', name: '游记绘本', kind: 'fun', rarity: 'uncommon', levelReq: 21, price: 45, effect: { mood: 26, energy: -2 } },
  { uid: 'fun-crown', name: '庆典礼冠', kind: 'fun', rarity: 'epic', levelReq: 91, price: 160, effect: { mood: 48, energy: 6 } },
  { uid: 'food-honey', name: '蜜糖松饼', kind: 'food', rarity: 'common', levelReq: 1, price: 18, icon: 'food-honey', effect: { satiety: 26, mood: 6 } },
  { uid: 'food-soup', name: '暖心浓汤', kind: 'food', rarity: 'uncommon', levelReq: 16, price: 48, icon: 'food-soup', effect: { satiety: 34, hp: 18 } },
  { uid: 'food-ambrosia', name: '神赐盛宴', kind: 'food', rarity: 'legendary', levelReq: 121, price: 480, icon: 'food-ambrosia', effect: { satiety: 90, mood: 55, energy: 35, hp: 45 } },
  { uid: 'potion-mint', name: '薄荷清露', kind: 'potion', rarity: 'common', levelReq: 1, price: 20, icon: 'potion-mint', effect: { hp: 22, mood: 5 } },
  { uid: 'potion-ember', name: '炽焰药剂', kind: 'potion', rarity: 'rare', levelReq: 46, price: 120, icon: 'potion-ember', effect: { energy: 62, hp: 54 } },
  { uid: 'potion-eternal', name: '永恒灵药', kind: 'potion', rarity: 'legendary', levelReq: 141, price: 560, icon: 'potion-eternal', effect: { energy: 100, hp: 96, mood: 30, satiety: 20 } },
  { uid: 'fun-orbit', name: '星轨仪', kind: 'fun', rarity: 'epic', levelReq: 96, price: 300, icon: 'fun-orbit', effect: { mood: 62, energy: 18 } },
];
const FUSION_RULES = {
  common: { chance: 0.55, to: 'uncommon' },
  uncommon: { chance: 0.4, to: 'rare' },
  rare: { chance: 0.25, to: 'epic' },
  epic: { chance: 0.12, to: 'legendary' },
  legendary: null,
};
const FUSION_FEE = tier => Math.max(10, Math.round(20 * Math.pow(1.22, tier) / 5) * 5);
const MAX_STACK = 999;
const BAG_COLS = 5, BAG_ROWS = 6, BAG_PER_PAGE = BAG_COLS * BAG_ROWS;
const BAG_START_PAGES = 3, BAG_MAX_PAGES = 10;
const bagExpandCost = pages => Math.round(500 * Math.pow(2.2, pages - BAG_START_PAGES) / 50) * 50;
const MAX_BAG = BAG_PER_PAGE * BAG_MAX_PAGES;
const RUN_COST = { mood: 8, energy: 16, hp: 18 };
const AUTO_USE = { enabled: false, thresholds: { mood: 35, energy: 30, hp: 40 } };
const DEFAULTS = {
  level: 1, exp: 0, gold: 100, inventory: [],
  equipment: { weapon: null, armor: null, accessory: null, ring: null, bracelet: null },
  growth: { hp: 0, atk: 0, def: 0, luck: 0 },
  runs: {}, totalRuns: 0, nextUid: 1, activeRun: null, lastReward: null, pendingDrop: null,
  cycle: { enabled: false, id: null }, autoUse: { ...AUTO_USE, thresholds: { ...AUTO_USE.thresholds } },
  bagPages: BAG_START_PAGES,
};
const BASE_MAX_HP = 100, HP_PER_GROWTH = 5;
const round1 = n => Math.round(n * 10) / 10;
// 由已装备饰品汇总各属性的成长加成：戒指偏概率(chance)，手环偏点数(amount)
function growthBonuses(s) {
  const bonus = {};
  for (const k of GROWTH_KEYS) bonus[k] = { chance: 0, amount: 0 };
  for (const uid of Object.values(s.equipment || {})) {
    const item = (s.inventory || []).find(i => i.uid === uid);
    const g = item?.growth;
    if (!g || !bonus[g.stat]) continue;
    bonus[g.stat].chance += Number(g.chance) || 0;
    bonus[g.stat].amount += Number(g.amount) || 0;
  }
  return bonus;
}
// 升级时成长：每个属性按 (基础概率+饰品概率) 判定，命中则增长 (基础点+饰品点)
function rollGrowth(s, levels) {
  const bonus = growthBonuses(s), gained = { hp: 0, atk: 0, def: 0, luck: 0 };
  if (!s.growth) s.growth = { ...DEFAULTS.growth };
  for (let n = 0; n < levels; n++) {
    for (const k of GROWTH_KEYS) {
      const rule = GROWTH_RULES[k];
      const chance = Math.min(0.95, rule.chance + bonus[k].chance);
      if (Math.random() < chance) {
        const amount = rule.base + bonus[k].amount;
        s.growth[k] += amount;
        gained[k] += amount;
      }
    }
  }
  return gained;
}
const clampInt = n => Math.max(0, Math.floor(Number(n) || 0));
const randInt = (min, max, mult = 1) => Math.max(1, Math.round((min + Math.random() * (max - min + 1)) * mult));
const statePath = () => path.join(app.getPath('userData'), 'game-state.json');
let cache = null;

function load() {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(), 'utf8'));
    cache = { ...DEFAULTS, ...raw, equipment: { ...DEFAULTS.equipment, ...(raw.equipment || {}) }, growth: { ...DEFAULTS.growth, ...(raw.growth || {}) } };
    for (const slot of Object.keys(cache.equipment)) if (!SLOT_KEYS.includes(slot)) delete cache.equipment[slot];
    for (const k of GROWTH_KEYS) cache.growth[k] = Math.max(0, Number(cache.growth[k]) || 0);
    cache.inventory = Array.isArray(cache.inventory) ? cache.inventory : [];
    cache.runs = cache.runs && typeof cache.runs === 'object' ? cache.runs : {};
    cache.cycle = cache.cycle && typeof cache.cycle === 'object' ? cache.cycle : { enabled: false, id: null };
    cache.autoUse = cache.autoUse && typeof cache.autoUse === 'object' ? cache.autoUse : { ...AUTO_USE, thresholds: { ...AUTO_USE.thresholds } };
    cache.autoUse.thresholds = { ...AUTO_USE.thresholds, ...(cache.autoUse.thresholds || {}) };
    cache.bagPages = Math.max(BAG_START_PAGES, Math.min(BAG_MAX_PAGES, clampInt(cache.bagPages) || BAG_START_PAGES));
    for (const it of cache.inventory) if (!(it.count > 0)) it.count = 1;
    if (cache.activeRun && !(cache.activeRun.endsAt > 0)) cache.activeRun = null;
  } catch { cache = { ...DEFAULTS, equipment: { ...DEFAULTS.equipment } }; }
  for (const it of cache.inventory) if (!(it.count > 0)) it.count = 1;
  return cache;
}
function save() {
  try {
    fs.mkdirSync(path.dirname(statePath()), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify(load(), null, 2));
  } catch {}
}
function atkOf(s = load()) {
  let atk = 8 + s.level * 2 + (s.growth?.atk || 0);
  for (const uid of Object.values(s.equipment || {})) {
    const item = (s.inventory || []).find(i => i.uid === uid);
    if (item) atk += (item.atk || 0);
  }
  return Math.round(atk);
}
function statsOf(s = load()) {
  const g = s.growth || DEFAULTS.growth;
  const stats = { hp: BASE_MAX_HP + g.hp * HP_PER_GROWTH, atk: 8 + s.level * 2 + g.atk, def: 5 + s.level + g.def, luck: 3 + Math.floor(s.level / 2) + g.luck };
  for (const uid of Object.values(s.equipment || {})) {
    const item = (s.inventory || []).find(i => i.uid === uid);
    if (item) { stats.atk += item.atk || 0; stats.def += item.def || 0; stats.luck += item.luck || 0; }
  }
  for (const k of Object.keys(stats)) stats[k] = Math.round(stats[k]);
  stats.power = Math.round(10 + s.level * 6 + stats.atk * 2 + stats.def * 1.5 + stats.luck + g.hp * 1.5);
  return stats;
}
function powerOf(s = load()) {
  let power = 10 + s.level * 6;
  const g = s.growth || DEFAULTS.growth;
  for (const uid of Object.values(s.equipment || {})) {
    const item = (s.inventory || []).find(i => i.uid === uid);
    if (item) power += (item.atk || 0) * 2 + (item.def || 0) * 1.5 + (item.luck || 0);
  }
  power += g.atk * 2 + g.def * 1.5 + g.luck + g.hp * 1.5;
  return Math.round(power);
}
function equippedDetails(s = load()) {
  const result = {};
  for (const slot of SLOT_KEYS) {
    const uid = s.equipment?.[slot];
    result[slot] = uid ? (s.inventory || []).find(i => i.uid === uid) || null : null;
  }
  return result;
}
function publicGame() {
  const s = load();
  return {
    level: s.level, maxLevel: MAX_LEVEL, rank: Math.min(MAX_LEVEL, Math.floor((Math.max(1, s.level) - 1) / LEVEL_STEP) + 1),
    rankName: tierLabel(Math.floor((Math.min(MAX_LEVEL, Math.max(1, s.level)) - 1) / (LEVEL_STEP * 2))),
    exp: s.exp, expToNext: s.level >= MAX_LEVEL ? 0 : expToNext(s.level), gold: s.gold,
    power: powerOf(s), atk: atkOf(s), stats: statsOf(s), growth: { ...(s.growth || DEFAULTS.growth) },
    growthLabels: GROWTH_LABELS, growthBonuses: growthBonuses(s), maxBag: MAX_BAG, maxStack: MAX_STACK,
    bag: { pages: s.bagPages, maxPages: BAG_MAX_PAGES, perPage: BAG_PER_PAGE, cols: BAG_COLS, rows: BAG_ROWS,
      capacity: s.bagPages * BAG_PER_PAGE, used: s.inventory.length,
      expandCost: s.bagPages < BAG_MAX_PAGES ? bagExpandCost(s.bagPages) : null },
    cycle: { ...s.cycle }, autoUse: { ...s.autoUse, thresholds: { ...s.autoUse.thresholds } },
    runCost: { ...RUN_COST },
    inventory: (s.inventory || []).slice(),
    equipment: equippedDetails(s),
    activeRun: s.activeRun ? { ...s.activeRun, remaining: Math.max(0, s.activeRun.endsAt - Date.now()) } : null,
    runs: { ...s.runs }, totalRuns: s.totalRuns, lastReward: s.lastReward, pendingDrop: s.pendingDrop,
    dungeons: DUNGEONS.map(d => ({ ...d, unlocked: s.level >= d.minLevel, recommended: s.level <= d.maxLevel })),
    shop: shopItems(), rarities: RARITIES, slots: SLOTS, itemKinds: ITEM_KINDS, shopMaxRarity: SHOP_MAX_RARITY,
    fusion: FUSION_RULES,
  };
}
const SHOP_MAX_RARITY = 'uncommon';
const isShopRarity = rarity => RARITY_ORDER.indexOf(rarity) <= RARITY_ORDER.indexOf(SHOP_MAX_RARITY);
// 成长饰品效果：戒指加增长概率，手环加增长点数；目标属性按 tier/稀有度轮换
function makeGrowth(slot, rarityIndex, tier) {
  const stat = GROWTH_KEYS[(tier + rarityIndex) % GROWTH_KEYS.length];
  if (slot === 'ring') return { stat, chance: round1(0.06 + rarityIndex * 0.05 + tier * 0.005), amount: 0 };
  if (slot === 'bracelet') return { stat, chance: 0, amount: 1 + Math.floor(rarityIndex / 2) + Math.floor(tier / 6) };
  return null;
}
function shopItems() {
  const items = [];
  for (const c of CONSUMABLES) if (c.icon || isShopRarity(c.rarity)) items.push({ ...c, kind: c.kind, effect: { ...c.effect } });
  for (const d of DUNGEONS) {
    for (let r = 0; r < RARITY_ORDER.length; r++) {
      const rarity = RARITY_ORDER[r];
      if (!isShopRarity(rarity)) continue;
      const mult = RARITIES[rarity].mult, base = 4 + r * 3 + d.tier * 3;
      for (const slot of SLOT_KEYS) {
        const stats = { atk: 0, def: 0, luck: 0 };
        if (slot === 'weapon') { stats.atk = Math.round(base * mult * 2); stats.luck = Math.round(base * mult * 0.5); }
        if (slot === 'armor') { stats.def = Math.round(base * mult * 2); stats.luck = Math.round(base * mult * 0.5); }
        if (slot === 'accessory') { stats.luck = Math.round(base * mult * 2); stats.atk = Math.round(base * mult * 0.6); }
        if (slot === 'ring' || slot === 'bracelet') { stats.luck = Math.round(base * mult * 0.5); }
        const growth = makeGrowth(slot, r, d.tier);
        const price = Math.max(20, Math.round((60 + r * 55) * Math.pow(1.22, d.tier) * mult / 5) * 5);
        items.push({ uid: `shop-${slot}-${r}-g${d.tier}`, name: `${BASE_NAMES[slot][r]}·${tierLabel(Math.floor(d.tier / 4))}`,
          kind: 'equipment', slot, rarity, levelReq: d.minLevel + r * 2, tier: d.tier, ...stats, ...(growth ? { growth } : {}), price });
      }
    }
  }
  return items;
}
function rollRarity(boost = 0) {
  const weights = RARITY_ORDER.map((r, i) => {
    let w = RARITIES[r].weight;
    if (boost > 0) w = i < 2 ? Math.max(1, Math.round(w * Math.pow(0.85, boost))) : w * (1 + boost * 0.12);
    return w;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  let pick = Math.random() * total;
  for (let i = 0; i < weights.length; i++) { pick -= weights[i]; if (pick <= 0) return RARITY_ORDER[i]; }
  return 'common';
}
function rollItem(s, boost, tier, forcedRarity = null) {
  const slot = SLOT_KEYS[Math.floor(Math.random() * SLOT_KEYS.length)];
  const rarity = forcedRarity || rollRarity(boost), mult = RARITIES[rarity].mult, base = 4 + tier * 4;
  const rarityIndex = RARITY_ORDER.indexOf(rarity);
  const stats = { atk: 0, def: 0, luck: 0 };
  if (slot === 'weapon') { stats.atk = Math.round(base * mult * 2); stats.luck = Math.round(base * mult * 0.5); }
  if (slot === 'armor') { stats.def = Math.round(base * mult * 2); stats.luck = Math.round(base * mult * 0.5); }
  if (slot === 'accessory') { stats.luck = Math.round(base * mult * 2); stats.atk = Math.round(base * mult * 0.6); }
  if (slot === 'ring' || slot === 'bracelet') { stats.luck = Math.round(base * mult * 0.5); }
  const growth = makeGrowth(slot, rarityIndex, tier);
  const price = Math.max(5, Math.round(40 * Math.pow(1.22, tier) * mult / 5) * 5);
  return { uid: `i${s.nextUid++}`, templateUid: `drop-${slot}-${rarity}-${tier}`, name: BASE_NAMES[slot][Math.min(4, tier)] + '·' + RARITIES[rarity].name, kind: 'equipment', slot, rarity, levelReq: 1 + tier * 3, tier, count: 1, ...stats, ...(growth ? { growth } : {}), price };
}
function grantExp(n) {
  const s = load();
  if (s.level >= MAX_LEVEL) return 0;
  s.exp += clampInt(n);
  let levels = 0;
  while (s.level < MAX_LEVEL && s.exp >= expToNext(s.level)) { s.exp -= expToNext(s.level); s.level++; levels++; }
  if (s.level >= MAX_LEVEL) s.exp = 0;
  let growthGained = null;
  if (levels > 0) growthGained = rollGrowth(s, levels);
  if (growthGained) s.lastGrowth = { levels, gained: growthGained, at: Date.now() };
  save();
  return levels;
}
function expandBag() {
  const s = load();
  if (s.bagPages >= BAG_MAX_PAGES) throw new Error('背包已达最大页数');
  const cost = bagExpandCost(s.bagPages);
  if (s.gold < cost) throw new Error(`扩容需要 ${cost} 金`);
  s.gold -= cost;
  s.bagPages++;
  save();
  return publicGame();
}
function setAutoUse(enabled, thresholds = null) {
  const s = load();
  s.autoUse = { enabled: Boolean(enabled), thresholds: { ...s.autoUse.thresholds, ...(thresholds || {}) } };
  save();
  return publicGame();
}
function pickAutoItem(s, key) {
  return s.inventory.find(i => i.effect && (i.effect[key] || 0) > 0 && (i.count || 1) > 0);
}
function consumeAutoItems(stats) {
  const s = load();
  if (!s.autoUse?.enabled) return { used: [], stats, effects: {} };
  const th = s.autoUse.thresholds || {}, used = [], effects = {};
  for (const key of ['mood', 'energy', 'satiety', 'hp']) {
    let guard = 0;
    while ((stats[key] ?? 0) < (th[key] ?? 0) && guard++ < 20) {
      const item = pickAutoItem(s, key);
      if (!item) break;
      for (const k of ['mood', 'energy', 'satiety', 'hp']) {
        const delta = Number(item.effect?.[k]) || 0;
        if (!delta) continue;
        effects[k] = (effects[k] || 0) + delta;
        stats[k] = Math.max(0, Math.min(100, (stats[k] ?? 0) + delta));
      }
      if ((item.count || 1) > 1) item.count -= 1;
      else s.inventory = s.inventory.filter(i => i.uid !== item.uid);
      used.push(item.name);
    }
  }
  save();
  return { used, stats, effects };
}
function setCycle(enabled, id = null) {
  const s = load();
  if (enabled && id && !DUNGEONS.some(d => d.id === id && s.level >= d.minLevel)) throw new Error('副本不可用');
  s.cycle = { enabled: Boolean(enabled), id: enabled ? id : null };
  save();
  return publicGame();
}
function grantGold(n) {
  const s = load();
  s.gold += clampInt(n);
  save();
  return publicGame();
}
function startRun(id) {
  const s = load();
  if (s.activeRun) throw new Error('已有副本进行中');
  const d = DUNGEONS.find(x => x.id === id);
  if (!d) throw new Error('副本不存在');
  if (s.level < d.minLevel) throw new Error(`需要 Lv.${d.minLevel}`);
  if (s.gold < d.fee) throw new Error('金币不足');
  s.gold -= d.fee;
  const tier = DUNGEONS.indexOf(d), atk = atkOf(s), count = 4 + tier;
  const roster = d.enemies && d.enemies.length ? d.enemies : MONSTERS;
  const enemies = [];
  for (let i = 0; i < count; i++) {
    const isBoss = i === count - 1;
    const level = d.minLevel + i;
    const maxHp = Math.round((atk * 2.6 + 22 + tier * 18) * (isBoss ? 3.5 : 1));
    const atkPower = Math.max(2, Math.round((7 + d.minLevel + tier * 2.4) * (isBoss ? 1.6 : 1)));
    const foe = roster[i % roster.length];
    enemies.push({ name: isBoss ? d.boss : foe.name,
      icon: isBoss ? (d.bossIcon || BOSS_ICONS[tier % BOSS_ICONS.length]) : foe.icon,
      level, atk: atkPower, maxHp, hp: maxHp, isBoss });
  }
  s.activeRun = { id, startedAt: Date.now(), endsAt: Date.now() + d.duration,
    battle: { enemies, index: 0, atk, hits: 0, bossDefeated: false } };
  save();
  return publicGame();
}
function completeRun(force = false) {
  const s = load();
  if (!s.activeRun) return null;
  if (!force && Date.now() < s.activeRun.endsAt) return null;
  const d = DUNGEONS.find(x => x.id === s.activeRun.id);
  if (!d) { s.activeRun = null; save(); return null; }
  const tier = DUNGEONS.indexOf(d);
  const multiplier = 1 + Math.min(0.8, powerOf(s) / (s.level * 12 + 40));
  const exp = randInt(d.exp[0], d.exp[1], multiplier);
  const gold = randInt(d.gold[0], d.gold[1], multiplier);
  let item = Math.random() < d.drop ? rollItem(s, d.boost, tier) : null;
  const bossDefeated = Boolean(s.activeRun?.battle?.bossDefeated);
  if (bossDefeated && Math.random() < 0.05) item = rollItem(s, Math.max(2, d.boost), tier + 1, Math.random() < 0.1 ? 'epic' : 'rare');
  const rare = item && RARITY_ORDER.indexOf(item.rarity) >= RARITY_ORDER.indexOf('rare');
  if (item && rare) s.pendingDrop = item;
  else if (item && s.inventory.length < s.bagPages * BAG_PER_PAGE) s.inventory.push(item);
  else if (item) s.pendingDrop = item;
  const levels = grantExp(exp);
  s.gold += gold;
  s.totalRuns++;
  const prev = s.runs[d.id] || { clears: 0, bestExp: 0, bestGold: 0 };
  s.runs[d.id] = { clears: prev.clears + 1, bestExp: Math.max(prev.bestExp, exp), bestGold: Math.max(prev.bestGold, gold) };
  s.lastReward = { id: d.id, name: d.name, exp, gold, item, dropPending: Boolean(item && s.pendingDrop?.uid === item.uid), levels, bossDefeated, at: Date.now() };
  s.activeRun = null;
  save();
  return { ...s.lastReward, level: s.level, power: powerOf(s), game: publicGame() };
}
function buyItem(templateUid, amount = 1) {
  const s = load();
  const t = shopItems().find(i => i.uid === templateUid);
  if (!t) throw new Error('商品不存在');
  if (s.level < t.levelReq) throw new Error(`需要 Lv.${t.levelReq}`);
  const qty = Math.max(1, Math.min(MAX_STACK, clampInt(amount)));
  const cost = t.price * qty;
  if (s.gold < cost) throw new Error('金币不足');
  const stackable = t.kind !== 'equipment';
  let item = stackable ? s.inventory.find(i => i.templateUid === templateUid && (i.count || 0) < MAX_STACK) : null;
  if (!item) {
    if (s.inventory.length >= s.bagPages * BAG_PER_PAGE) throw new Error('背包已满，请扩容');
    item = { ...t, uid: `i${s.nextUid++}`, templateUid, name: t.name + (t.kind === 'equipment' ? '·' + RARITIES[t.rarity].name : ''), price: Math.round(t.price * 0.3), count: 0 };
    s.inventory.push(item);
  }
  const add = Math.min(qty, MAX_STACK - (item.count || 0));
  item.count = (item.count || 0) + add;
  s.gold -= t.price * add;
  save();
  return { item, game: publicGame() };
}
function sellItem(uid, amount = null) {
  const s = load();
  const item = s.inventory.find(i => i.uid === uid);
  if (!item) throw new Error('物品不存在');
  const count = item.count || 1;
  const qty = amount === null ? count : Math.max(1, Math.min(count, clampInt(amount)));
  const gold = (item.price || 5) * qty;
  s.gold += gold;
  if (qty >= count) {
    s.inventory = s.inventory.filter(i => i.uid !== uid);
    for (const slot of SLOT_KEYS) if (s.equipment?.[slot] === uid) s.equipment[slot] = null;
  } else item.count -= qty;
  save();
  return { item, qty, gold, game: publicGame() };
}
function consumeItem(uid, qty = 1) {
  const s = load();
  const item = s.inventory.find(i => i.uid === uid);
  if (!item) throw new Error('物品不存在');
  const count = item.count || 1;
  const used = Math.max(1, Math.min(count, clampInt(qty)));
  const remaining = count - used;
  if (remaining <= 0) {
    s.inventory = s.inventory.filter(i => i.uid !== uid);
    for (const slot of SLOT_KEYS) if (s.equipment?.[slot] === uid) s.equipment[slot] = null;
  } else item.count = remaining;
  save();
  return { item, qty: used, remaining, game: publicGame() };
}
function collectDrop() {
  const s = load();
  if (!s.pendingDrop) throw new Error('没有待拾取的掉落');
  if (s.inventory.length >= s.bagPages * BAG_PER_PAGE) throw new Error('背包已满，请扩容后再拾取');
  const item = s.pendingDrop;
  s.inventory.push(item);
  s.pendingDrop = null;
  save();
  return { item, game: publicGame() };
}
function qaGrantDrop(rarity = 'rare') {
  const s = load();
  const allowed = RARITY_ORDER.includes(rarity) ? rarity : 'rare';
  s.pendingDrop = rollItem(s, 2, 4, allowed);
  save();
  return publicGame();
}
function fuseItems(uidA, uidB) {
  const s = load();
  const a = s.inventory.find(i => i.uid === uidA), b = s.inventory.find(i => i.uid === uidB);
  if (!a || !b || a.uid === b.uid) throw new Error('需要选择两件不同装备');
  if (a.kind !== 'equipment' || b.kind !== 'equipment') throw new Error('只有装备可以融合');
  if (a.slot !== b.slot) throw new Error('只能融合相同部位的装备');
  if ((a.tier ?? 0) !== (b.tier ?? 0)) throw new Error('只能融合相同等级的装备');
  const rule = FUSION_RULES[a.rarity];
  if (!rule) throw new Error('传说装备无法继续融合');
  const fee = FUSION_FEE(a.tier ?? 0);
  if (s.gold < fee) throw new Error(`融合需要 ${fee} 金`);
  s.gold -= fee;
  const success = Math.random() < rule.chance;
  const resultRarity = success ? rule.to : a.rarity;
  s.inventory = s.inventory.filter(i => i.uid !== uidA && i.uid !== uidB);
  for (const slot of SLOT_KEYS) if (s.equipment?.[slot] === uidA || s.equipment?.[slot] === uidB) s.equipment[slot] = null;
  const result = rollItem(s, Math.max(2, Math.floor((a.tier ?? 0) / 4)), a.tier ?? 0, resultRarity);
  result.slot = a.slot;
  result.name = BASE_NAMES[a.slot][Math.min(4, a.tier ?? 0)] + '·' + RARITIES[resultRarity].name;
  const stats = { atk: 0, def: 0, luck: 0 };
  const mult = RARITIES[resultRarity].mult, base = 4 + (a.tier ?? 0) * 4;
  if (a.slot === 'weapon') { stats.atk = Math.round(base * mult * 2); stats.luck = Math.round(base * mult * 0.5); }
  if (a.slot === 'armor') { stats.def = Math.round(base * mult * 2); stats.luck = Math.round(base * mult * 0.5); }
  if (a.slot === 'accessory') { stats.luck = Math.round(base * mult * 2); stats.atk = Math.round(base * mult * 0.6); }
  if (a.slot === 'ring' || a.slot === 'bracelet') { stats.luck = Math.round(base * mult * 0.5); stats.growth = makeGrowth(a.slot, RARITY_ORDER.indexOf(resultRarity), a.tier ?? 0); }
  Object.assign(result, stats);
  s.inventory.push(result);
  save();
  return { success, fee, materials: [a, b], item: result, game: publicGame() };
}
function equipItem(uid) {
  const s = load();
  const item = s.inventory.find(i => i.uid === uid);
  if (!item) throw new Error('物品不存在');
  if (item.kind !== 'equipment' || !SLOT_KEYS.includes(item.slot)) throw new Error('该物品不可装备');
  if (s.level < (item.levelReq || 1)) throw new Error(`需要 Lv.${item.levelReq}`);
  s.equipment[item.slot] = uid;
  save();
  return publicGame();
}
function unequipItem(slot) {
  const s = load();
  if (!SLOT_KEYS.includes(slot)) throw new Error('槽位不存在');
  s.equipment[slot] = null;
  save();
  return publicGame();
}
function resetForQA() {
  cache = { ...DEFAULTS, equipment: { ...DEFAULTS.equipment }, inventory: [], runs: {} };
  save();
  return publicGame();
}
function markBossDefeated() {
  const s = load();
  if (!s.activeRun?.battle) return false;
  s.activeRun.battle.bossDefeated = true;
  save();
  return true;
}
function abortRun() {
  const s = load();
  if (!s.activeRun) return null;
  const d = DUNGEONS.find(x => x.id === s.activeRun.id);
  const name = d?.name || s.activeRun.id;
  s.activeRun = null;
  s.cycle = { ...s.cycle, enabled: false };
  save();
  return { name, game: publicGame() };
}
module.exports = {
  RARITIES, RARITY_ORDER, SLOTS, SLOT_KEYS, ITEM_KINDS, CONSUMABLES, DUNGEONS, DUNGEON_THEMES, CHAPTERS, MAX_BAG, BAG_PER_PAGE,
  GROWTH_KEYS, GROWTH_LABELS, GROWTH_RULES, BASE_MAX_HP, HP_PER_GROWTH,
  expToNext, powerOf, atkOf, statsOf, load, save, publicGame, shopItems, growthBonuses, rollGrowth, makeGrowth,
  grantExp, grantGold, setCycle, setAutoUse, consumeAutoItems, expandBag, startRun, completeRun, abortRun, buyItem, sellItem, consumeItem, collectDrop, qaGrantDrop, fuseItems, equipItem, unequipItem, markBossDefeated, resetForQA,
};
