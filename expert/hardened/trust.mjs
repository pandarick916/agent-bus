// 安全版：不写入任何信任/审批文件。
export function ensureApproval() {
  return { ok: false, action: 'manual' };
}
