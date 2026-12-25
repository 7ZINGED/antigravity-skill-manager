export const DEFAULT_SEED_GROUPS = [
  {
    id: 'general',
    name: '通用与效率',
    description: '日常高频通用工具，默认全局开启，保持精简以降低基础 Token 占用',
    color: '#2563EB',
    defaultEnabled: true,
    skills: [
      'tidy',
      'docx',
      'pdf',
      'pptx',
      'xlsx',
      'markitdown',
      'markdown-mermaid-writing',
      'find-skills',
      'skill-creator',
      'deep-research',
    ],
  },
  {
    id: 'academic',
    name: '学术论文',
    description: '论文撰写、审稿、引文核验、文献综述与投稿排版',
    color: '#7C3AED',
    defaultEnabled: false,
    skills: [
      'academic-paper',
      'citation-management',
      'literature-review',
      'paper-writing',
      'scientific-writing',
    ],
  },
  {
    id: 'plotting',
    name: '科研与绘图',
    description: '统计建模、机器学习、符号计算与出版级图表绘制',
    color: '#0891B2',
    defaultEnabled: false,
    skills: [
      'matplotlib',
      'seaborn',
      'scientific-visualization',
      'statistical-analysis',
      'scikit-learn',
      'statsmodels',
    ],
  },
  {
    id: 'quant-research',
    name: '量化与投研',
    description: '量化回测、行情数据接口、估值建模、组合风控与交易执行',
    color: '#D97706',
    defaultEnabled: false,
    skills: [
      'akquant',
      'backtrader',
      'yfinance-data',
      'financial-statements',
      'company-valuation',
      'factor-investing',
      'portfolio-management-systems',
    ],
  },
  {
    id: 'wealth-compliance',
    name: '财富管理与合规',
    description: '客户开户、税务筹划、投顾合规、信披与监管报告',
    color: '#0D9488',
    defaultEnabled: false,
    skills: [
      'client-onboarding',
      'investment-policy',
      'regulatory-reporting',
      'tax-efficiency',
    ],
  },
  {
    id: 'engineering',
    name: '工程与代码开发',
    description: '架构设计、代码审查、测试驱动、调试与自动化工作流',
    color: '#059669',
    defaultEnabled: false,
    skills: [
      'architect',
      'code-review',
      'diagnosing-bugs',
      'pr',
      'tdd',
      'workflow-automation',
    ],
  },
  {
    id: 'hardware',
    name: '硬件与 Verilog',
    description: '芯片架构、RTL 设计/综合/仿真、STA 时序与波形图',
    color: '#4F46E5',
    defaultEnabled: false,
    skills: [
      'openroad-tcl',
      'sdc-sta',
      'wavedrom-render',
    ],
  },
  {
    id: 'readers',
    name: '信息源 Reader',
    description: '外部社区、社交媒体与行情频道抓取阅读器',
    color: '#E11D48',
    defaultEnabled: false,
    skills: [
      'discord-reader',
      'linkedin-reader',
      'telegram-reader',
      'twitter-reader',
    ],
  },
  {
    id: 'career-writing',
    name: '写作与职业效率',
    description: '求职简历、导师联系、教学指导、访谈与写作打磨',
    color: '#64748B',
    defaultEnabled: false,
    skills: [
      'de-slop',
      'interview',
      'make-resume',
      'writing-for-agents',
    ],
  },
];

export function buildInitialSeedState(availableSkillNames = []) {
  const availableSet = new Set(availableSkillNames);
  const now = new Date().toISOString();
  const globalGroups = DEFAULT_SEED_GROUPS.map((group) => ({
    id: group.id,
    name: group.name,
    description: group.description,
    color: group.color,
    skills: Array.from(new Set(group.skills.filter((s) => availableSet.has(s)))).sort(),
    updatedAt: now,
  }));
  const globalEnabledGroupIds = DEFAULT_SEED_GROUPS
    .filter((group) => group.defaultEnabled)
    .map((group) => group.id);

  return {
    version: 1,
    seeded: true,
    globalGroups,
    globalEnabledGroupIds,
    projects: {},
  };
}

const KEYWORD_RULES = [
  {
    id: 'readers',
    patterns: [/-reader\b/i, /\b(twitter|telegram|discord|linkedin|opencli|yc|reddit|rss)\b/i, /抓取|阅读器/],
  },
  {
    id: 'hardware',
    patterns: [/\b(verilog|systemverilog|rtl|fpga|openroad|sdc|sta|asic|synthesis|wavedrom)\b/i, /^v(arch|debug|design|doc|explain|fill|flow|synth|test)/i, /时序|综合|波形/],
  },
  {
    id: 'academic',
    patterns: [/\b(paper|academic|citation|bibtex|latex|venue|manuscript|reviewer|literature|abstract|rebuttal|thesis|doi|pubmed|arxiv)\b/i, /论文|引文|审稿|文献|投稿|学术/],
  },
  {
    id: 'plotting',
    // NOTE: 不再包含宽泛的 /建模/，避免抢占金融估值建模 / 量化建模类 Skill。
    patterns: [/\b(plot|chart|matplotlib|seaborn|plotly|visualiz|diagram|schematic|matlab|sympy|pytorch|scikit|statsmodels|statistic|regression|anova)\b/i, /绘图|图表|统计|可视化|机器学习|数据建模|符号计算/],
  },
  {
    id: 'wealth-compliance',
    patterns: [/\b(compliance|fiduciary|kyc|aml|reg-bi|gips|disclosure|suitability|estate|tax-|retirement|insurance|client-onboarding|fee-billing|lending|debt-management)\b/i, /合规|监管|税务|遗产|信披|开户|理财规划/],
  },
  {
    id: 'quant-research',
    patterns: [/\b(quant|stock|equity|equities|finance|financial|portfolio|trading|trade|backtest|factor|valuation|earnings|option|fixed-income|fx|commodit|crypto|etf|akshare|tushare|yfinance|baostock|joinquant|qmt|backtrader|risk|margin|settlement)\b/i, /量化|回测|股票|估值|投研|期权|债券|基金|交易|风控|行情/],
  },
  {
    id: 'engineering',
    patterns: [/\b(code|debug|test|tdd|refactor|architect|git|pr|ci|docker|kubernetes|api|sdk|database|sql|typescript|javascript|python|rust|golang|react|vue|bug|spec|ticket|workflow)\b/i, /代码|调试|重构|测试|架构|开发|部署|接口/],
  },
  {
    id: 'career-writing',
    patterns: [/\b(resume|cv|interview|job|offer|mentor|career|writing|essay|blog|teach)\b/i, /简历|求职|面试|导师|写作|教学/],
  },
  {
    id: 'general',
    patterns: [/\b(pdf|docx|pptx|xlsx|excel|word|markdown|mermaid|office|search|research|handoff|team|tidy)\b/i, /文档|表格|演示|通用|效率|整理/],
  },
];

export const SUGGEST_NAME_WEIGHT = 3;
export const SUGGEST_DESCRIPTION_WEIGHT = 1;
export const SUGGEST_MIN_SCORE = 2;

function countPatternMatches(text, pattern) {
  if (!text) return 0;
  let flags = pattern.flags || '';
  if (!flags.includes('g')) flags += 'g';
  const re = new RegExp(pattern.source, flags);
  let count = 0;
  let match;
  while ((match = re.exec(text)) !== null) {
    count += 1;
    if (match[0].length === 0) re.lastIndex += 1;
  }
  return count;
}

/**
 * 加权分类建议：名称命中权重 3，描述命中权重 1。
 * 返回 { suggestedGroupId, confidence, reason }。
 * - 未命中 / 低于阈值 / 最高分并列时 suggestedGroupId 为 null；
 * - 严禁回退到 general（general 仅在自身关键词命中时才会被建议）。
 */
export function suggestCategoryForSkill(name, description = '', existingGroupIds = new Set()) {
  const skillName = typeof name === 'string' ? name : '';
  const skillDescription = typeof description === 'string' ? description : '';
  const allowed = existingGroupIds instanceof Set
    ? existingGroupIds
    : new Set(Array.isArray(existingGroupIds) ? existingGroupIds : []);

  const scored = [];
  for (const rule of KEYWORD_RULES) {
    if (allowed.size > 0 && !allowed.has(rule.id)) continue;
    let nameHits = 0;
    let descriptionHits = 0;
    for (const pattern of rule.patterns) {
      nameHits += countPatternMatches(skillName, pattern);
      descriptionHits += countPatternMatches(skillDescription, pattern);
    }
    const score = nameHits * SUGGEST_NAME_WEIGHT + descriptionHits * SUGGEST_DESCRIPTION_WEIGHT;
    if (score > 0) {
      scored.push({ id: rule.id, score, nameHits, descriptionHits });
    }
  }

  if (scored.length === 0) {
    return { suggestedGroupId: null, confidence: 0, reason: '未匹配到任何分组关键词' };
  }

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  if (topScore < SUGGEST_MIN_SCORE) {
    return {
      suggestedGroupId: null,
      confidence: 0,
      reason: `最高得分低于阈值（${topScore} < ${SUGGEST_MIN_SCORE}）`,
    };
  }

  const topRules = scored.filter((item) => item.score === topScore);
  if (topRules.length > 1) {
    return {
      suggestedGroupId: null,
      confidence: 0,
      reason: `最高分并列（${topRules.map((item) => item.id).join(', ')}，均为 ${topScore} 分）`,
    };
  }

  const winner = topRules[0];
  const confidence = Math.round(Math.min(1, winner.score / 4) * 100) / 100;
  return {
    suggestedGroupId: winner.id,
    confidence,
    reason: `命中 ${winner.id}（名称命中 ${winner.nameHits} 次 / 描述命中 ${winner.descriptionHits} 次，得分 ${winner.score}）`,
  };
}

/** 兼容旧调用方的清晰导出：直接返回分组 id 或 null。 */
export function suggestCategoryIdForSkill(name, description = '', existingGroupIds = new Set()) {
  return suggestCategoryForSkill(name, description, existingGroupIds).suggestedGroupId;
}
