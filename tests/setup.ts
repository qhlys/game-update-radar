import { Socket } from 'node:net';
import { BatchInterceptor } from '@mswjs/interceptors';
import nodeInterceptors from '@mswjs/interceptors/presets/node';
import { afterAll, afterEach } from 'vitest';

// 模块导入阶段也禁止联网。即使业务捕获了异常，测试仍会在结束时失败。
const attempts: string[] = [];
const offline = new BatchInterceptor({ name: 'offline', interceptors: nodeInterceptors });
offline.on('request', ({ request, controller }) => {
  attempts.push(request.method);
  controller.errorWith(new Error('离线测试禁止联网'));
});
offline.apply();
const original = Socket.prototype.connect;
Socket.prototype.connect = function (): never {
  attempts.push('socket');
  throw new Error('离线测试禁止建立网络连接');
};
afterEach(() => {
  if (attempts.length) throw new Error('意外网络请求 ' + attempts.splice(0).join(', '));
});
afterAll(() => {
  Socket.prototype.connect = original;
  offline.dispose();
});
