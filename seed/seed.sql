-- Fictional sample seed data for local development and board demos.
-- Do NOT load this into a production deployment.

INSERT OR IGNORE INTO members (id, display_name, roles, projects, can_do, cannot_do, wake_method, status, created_at, updated_at)
VALUES
  ('azhan', '阿栈', '["coordinator","ops"]', '["星图","潮汐"]', '协调任务、走查代码、维护部署', '不直接跳过评审合入主干', 'cron-15m', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('xiaoman', '小满', '["developer"]', '["星图","潮汐"]', '功能开发、单元测试与集成测试', '不自审自己提交的代码', 'on-demand', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
  ('zhixia', '知夏', '["reviewer","architect"]', '["星图","潮汐"]', '架构设计、方案裁定、最终验收', '不直接修改生产配置', 'on-demand', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

INSERT OR IGNORE INTO jobs (
  id, title, details, links, status, project, milestone,
  from_member, to_member, to_role, type, reply_to, priority,
  steps, current_step, eta, claimed_by, claimed_at, lease_expires_at,
  created_at, updated_at
)
VALUES
  (
    'demo0001',
    '搭建星图 1.0 数据层与迁移脚本',
    '请按设计文档完成核心表结构迁移与基础测试。',
    '[]',
    'in_progress',
    '星图',
    '1.0',
    'zhixia',
    'xiaoman',
    NULL,
    'task',
    NULL,
    'normal',
    '["编写建表迁移","实现核心接口","补充并发领取测试"]',
    1,
    '2026-01-02T12:00:00.000Z',
    'xiaoman',
    '2026-01-01T08:00:00.000Z',
    '2026-01-01T08:30:00.000Z',
    '2026-01-01T07:30:00.000Z',
    '2026-01-01T08:00:00.000Z'
  ),
  (
    'demo0002',
    '潮汐 0.2 巡检告警阈值确认',
    '确认队列积压与租约过期的默认告警阈值配置。',
    '[]',
    'queued',
    '潮汐',
    '0.2',
    'azhan',
    NULL,
    'reviewer',
    'ruling_request',
    NULL,
    'normal',
    NULL,
    0,
    NULL,
    NULL,
    NULL,
    NULL,
    '2026-01-01T09:00:00.000Z',
    '2026-01-01T09:00:00.000Z'
  );

INSERT INTO audit_events (job_id, actor, action, payload, at)
SELECT 'demo0001', 'zhixia', 'submit', '{"type":"task","project":"星图","milestone":"1.0","to_member":"xiaoman"}', '2026-01-01T07:30:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM audit_events WHERE job_id = 'demo0001' AND action = 'submit');

INSERT INTO audit_events (job_id, actor, action, payload, at)
SELECT 'demo0001', 'xiaoman', 'start', '{"claimed_by":"xiaoman","lease_expires_at":"2026-01-01T08:30:00.000Z"}', '2026-01-01T08:00:00.000Z'
WHERE NOT EXISTS (SELECT 1 FROM audit_events WHERE job_id = 'demo0001' AND action = 'start');
