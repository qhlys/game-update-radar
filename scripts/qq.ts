import { qqCommand } from './qq-command';

try {
  process.exitCode = await qqCommand(process.argv.slice(2));
} catch (e) {
  // 不打印来自 HTTP、系统路径、JSON 或参数解析的原始异常。
  const safe = e instanceof Error && /^(QQ 网关|缺少 QQBOT_|等待事件超时|用法：|补推记录)/.test(e.message);
  const code = e && typeof e === 'object' && 'code' in e ? String(e.code) : '';
  if (safe) console.error(e.message);
  else if (/^\d+$/.test(code)) console.error('QQ 鉴权或网关失败，错误码 '+code+'，请检查凭证和权限');
  else console.error('QQ 命令失败，请检查环境变量、参数、网关或本地记录');
  process.exitCode = 1;
}
