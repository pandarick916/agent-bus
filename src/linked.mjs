// 父子工作空间：一个项目常常嵌在另一个已初始化项目里（例：工作区根目录 与 其下的子项目）。
// 子空间启动的会话默认只看到自己的事件，所以会「看不到主空间的进展」。
// 这里提供祖先发现，让 brief/search 可以合并查看（写入仍然各写各的）。
import fs from 'node:fs';
import path from 'node:path';

function initialized(dir) {
  try {
    return fs.existsSync(path.join(dir, '.agent-bus', 'config.json'));
  } catch {
    return false;
  }
}

/** 返回 [当前项目, 上级已初始化项目...]（由近及远，去重） */
export function linkedProjects(project) {
  const out = [];
  const seen = new Set();
  let dir = path.resolve(project);
  while (true) {
    const key = dir.toLowerCase();
    if (!seen.has(key) && initialized(dir)) {
      seen.add(key);
      out.push(dir);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return out;
}

/** 上级（主空间）列表，不含自己 */
export function ancestorProjects(project) {
  return linkedProjects(project).slice(1);
}

/**
 * 根空间：链上最顶层的已初始化项目。一个工作区树只有一份记忆库。
 * 没有任何上级时，根就是自己。
 */
export function rootProject(project) {
  const list = linkedProjects(project);
  return list.length ? list[list.length - 1] : path.resolve(project);
}

/** 事件库目录：统一落在根空间，子空间不再各存一份 */
export function eventsDir(project) {
  return path.join(rootProject(project), '.agent-bus');
}

/** 当前项目是否是某个更大空间的子空间 */
export function isChildSpace(project) {
  return path.resolve(project).toLowerCase() !== rootProject(project).toLowerCase();
}
