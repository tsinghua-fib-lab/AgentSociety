import { readFile, writeFile } from 'node:fs/promises';
import { json } from 'node:stream/consumers';
import { compile } from 'json-schema-to-typescript';

// 仅生成插件实际使用且后端已声明响应模型的接口。直接读取本地 OpenAPI，无需启动服务。
const { paths, components } = await json(process.stdin);
// FastAPI 自动添加的字段标题会让生成器为每个 boolean 等标量单独创建别名。
for (const schema of Object.values(components.schemas)) {
  for (const field of Object.values(schema.properties ?? {})) delete field.title;
}
const routes = {
  '/api/v1/modules/agent_classes': 'get',
  '/api/v1/modules/env_module_classes': 'get',
  '/api/v1/agent-skills/list': 'get',
  '/api/v1/agent-skills/scan': 'post',
  '/api/v1/agent-skills/import': 'post',
};
const properties = {};
for (const [path, method] of Object.entries(routes)) {
  const schema = paths[path]?.[method]?.responses[200]?.content?.['application/json']?.schema;
  if (!schema?.$ref) throw new Error(`缺少响应模型 ${method} ${path}`);
  properties[path] = schema;
}
const source = await compile({
  type: 'object', properties, required: Object.keys(routes), components,
}, 'BackendResponses', {
  bannerComment: '// 由 make generate-api-types 从 FastAPI 生成，请勿手动修改。',
  additionalProperties: false,
  style: { singleQuote: true, printWidth: 110 },
});
const file = new URL('../src/shared/backendResponses.gen.ts', import.meta.url);
if (process.argv.includes('--check')) {
  if (await readFile(file, 'utf8') !== source) throw new Error('接口定义已变更，请执行 make generate-api-types');
} else {
  await writeFile(file, source);
}
