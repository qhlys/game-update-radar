import { pipelineCommand } from './pipeline-command';

try {
  process.exitCode = (await pipelineCommand(process.argv.slice(2))).exitCode;
} catch (error) {
  // 不输出原始 HTTP、参数或配置值。
  const type = error instanceof Error ? error.name : 'Error';
  console.error('管线执行失败，请检查参数、环境变量和 data 文件完整性。');
  console.log(JSON.stringify({exitCode:2,error:type}));
  process.exitCode = 2;
}
