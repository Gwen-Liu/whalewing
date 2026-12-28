import * as fs from 'node:fs/promises';
import path from 'node:path';
import { FileSystemSkillProvider } from '@deepseek-ai/dsh-skill-filesystem';
import { fail } from './vault.js';
import { skillArea, stat } from './skill-files.js';
import { containsSymlink } from './skills.js';
import { isInside, localSkillContext, safeSkillDiscoveryFs } from './skill-roots.js';

// 与目标版 DSH @deepseek-ai/dsh-skill 的 BUNDLED_SKILL_RANK 一致（低于用户个人覆盖 400），保证用户覆盖优先于内置原件。
const BUNDLED_SKILL_RANK = 600;

/** 比较已通过 SkillFiles.resolve() 验证的受管路径与候选路径是否同一文件（兼容 Windows 8.3 短文件名，不跟随未验路径）。 */
async function matchesVerifiedPath(verifiedPath, locatorPath) {
  if (!locatorPath) return false;
  if (path.relative(verifiedPath, locatorPath) === '') return true;
  try { return path.relative(await fs.realpath(verifiedPath), locatorPath) === ''; }
  catch { /* 已校验路径不存在或不可解析真实路径时按不匹配拒绝 */ return false; }
}

/** 复用宿主发现器，仅在本插件边界检查员工技能正文与来源记录是否完好；来源笔记变了不撤下，只在技能库标待复核。 */
export class WhalewingSkillProvider extends FileSystemSkillProvider {
  constructor(ctx, control, library, features) {
    // 演进活动目录与内置随包目录均通过受控 customSkillDirs + safeSkillDiscoveryFs 在读正文前跳过链接，避免 DSH bundledSkillDir 旁路直读外部联接正文。
    const activeFs = safeSkillDiscoveryFs(() => ctx.get?.('fs'), { root: library.activeDir });
    const safeCtx = new Proxy(ctx, {
      get(target, key, receiver) {
        if (key === 'get') return name => name === 'fs' ? activeFs : target.get?.(name);
        return Reflect.get(target, key, receiver);
      },
    });
    super(safeCtx, control, { providerName: 'whalewing', includeDefaultRoots: false, customSkillDirs: [library.activeDir], watchFollowSymlinks: false });
    this.builtinProvider = new FileSystemSkillProvider(
      localSkillContext(ctx, safeSkillDiscoveryFs(() => ctx.get?.('fs'), { root: library.builtinDir })),
      control,
      { providerName: 'whalewing', includeDefaultRoots: false, customSkillDirs: [library.builtinDir], watchFollowSymlinks: false },
    );
    this.hostCtx = ctx;
    this.library = library;
    this.features = features;
    this.control = control;
    this.extensions = new Map();
    this.retiring = new Set();
    this.closed = false;
    this.stop = ctx.on('whalewing/changed', () => { this.prune(); });
  }

  active() { return this.features().features.filter(feature => !feature.error); }

  bundledEnabled(candidate) {
    if (candidate.name === 'whalewing-check') return true;
    return this.active().some(feature => feature.package === 'dsh-whalewing' && feature.skills.some(directory => path.basename(directory) === candidate.name));
  }

  /** 先经 SkillFiles.resolve() 校验祖先与路径非链接，再校验内置随包目录内部不含附属联接。 */
  async isValidBuiltinCandidate(candidate, signal) {
    if (!this.bundledEnabled(candidate)) return false;
    const locatorPath = typeof candidate?.locator?.path === 'string' ? path.resolve(candidate.locator.path) : '';
    if (!locatorPath) return false;
    try {
      const resolvedFile = await this.library.files.resolve(`${skillArea}/builtin/${candidate.name}/SKILL.md`);
      if (!(await matchesVerifiedPath(resolvedFile, locatorPath))) return false;
      const fileInfo = await stat(resolvedFile);
      if (!fileInfo || fileInfo.isSymbolicLink()) return false;
      return !(await containsSymlink(path.dirname(resolvedFile), signal, this.library.vault.limits.maxFiles));
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return false;
    }
  }

  /** 先核对候选实际路径与技能身份并经 SkillFiles.resolve() 校验祖先非链接，再校验演进活动目录内部不含附属联接。 */
  async isValidActiveCandidate(candidate, signal) {
    const locatorPath = typeof candidate?.locator?.path === 'string' ? path.resolve(candidate.locator.path) : '';
    if (!locatorPath) return false;
    try {
      const expected = await this.library.files.resolve(this.library.location(candidate.name, 'active'));
      if (!(await matchesVerifiedPath(expected, locatorPath))) return false;
      return !(await containsSymlink(path.dirname(expected), signal, this.library.vault.limits.maxFiles));
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      return false;
    }
  }

  // 扩展带的技能目录，加上开着的插件包里的技能目录：都按随包技能交给 DSH 发现，只读。
  extensionRoots() {
    return new Set([
      ...this.active().filter(feature => feature.kind === 'extension').flatMap(feature => feature.skills.map(directory => path.resolve(directory))),
      ...(this.library.packs?.enabledRoots ?? []),
    ]);
  }

  prune() {
    const roots = this.closed ? new Set() : this.extensionRoots();
    for (const [directory, provider] of this.extensions) {
      if (roots.has(directory)) continue;
      this.extensions.delete(directory);
      const operation = Promise.resolve().then(() => provider.dispose());
      this.retiring.add(operation);
      operation.then(() => this.retiring.delete(operation), error => { this.retiring.delete(operation); this.cleanupError ??= error; });
    }
  }

  async list(options) {
    await this.library.ensureReady(options.signal);
    if (this.closed) fail('FEATURE_CLOSED', '技能来源已卸载');
    await this.library.packs?.load(options.signal);
    const observed = await super.list(options);
    const builtinObserved = await this.builtinProvider.list(options);
    if (this.closed) fail('FEATURE_CLOSED', '技能来源已卸载');
    const candidates = Array.isArray(observed) ? observed : observed.candidates;
    const builtinCandidates = Array.isArray(builtinObserved) ? builtinObserved : builtinObserved.candidates;
    const accepted = [];
    for (const candidate of builtinCandidates) {
      if (await this.isValidBuiltinCandidate(candidate, options.signal)) {
        accepted.push({ ...candidate, source: 'bundled', rank: BUNDLED_SKILL_RANK });
      }
    }
    for (const candidate of candidates) {
      try {
        if (!(await this.isValidActiveCandidate(candidate, options.signal))) continue;
        await this.library.read(candidate.name);
        accepted.push(candidate);
      } catch (error) {
        // 损坏的个人方法退出可用目录视图；面板保留原件和诊断供修订。
        if (!['SKILL_STALE', 'SKILL_SOURCE_ROOT', 'NOT_FOUND', 'SKILL_NOT_FOUND', 'SKILL_NAME', 'SKILL_FORMAT', 'SKILL_SOURCE', 'SYMLINK', 'PATH', 'METADATA', 'INVALID_TEXT', 'SIZE', 'NOT_INITIALIZED'].includes(error.code)) throw error;
      }
    }
    const roots = this.extensionRoots();
    this.prune();
    let complete = (Array.isArray(observed) ? true : observed.complete) && (Array.isArray(builtinObserved) ? true : builtinObserved.complete);
    for (const directory of roots) {
      if (this.closed || !this.extensionRoots().has(directory)) continue;
      let provider = this.extensions.get(directory);
      if (!provider) {
        provider = new FileSystemSkillProvider(localSkillContext(this.hostCtx), this.control, { providerName: 'whalewing', includeDefaultRoots: false, bundledSkillDir: directory, watchFollowSymlinks: false });
        this.extensions.set(directory, provider);
      }
      const found = await provider.list(options);
      if (this.closed || !this.extensionRoots().has(directory)) continue;
      accepted.push(...(Array.isArray(found) ? found : found.candidates));
      complete &&= Array.isArray(found) ? true : found.complete;
    }
    if (this.closed) fail('FEATURE_CLOSED', '技能来源已卸载');
    // 发现过程中发生关闭时，迟到结果也不重新暴露已停用的随包内容。
    const current = accepted.filter(candidate => candidate.source !== 'bundled' || this.allowed(candidate));
    return Array.isArray(observed) && Array.isArray(builtinObserved) && complete ? current : { candidates: current, complete };
  }

  allowed(candidate) {
    if (this.closed) return false;
    if (candidate.source === 'bundled') {
      // 目录和技能位置可能一边是短文件名或联接、一边是真实路径，按真实路径比较。
      const location = candidate.locator.path;
      if (isInside(this.library.builtinDir, location)) return this.bundledEnabled(candidate);
      return [...this.extensionRoots()].some(directory => isInside(directory, location));
    }
    return true;
  }

  async get(candidate, options) {
    if (!this.allowed(candidate)) fail('FEATURE_DISABLED', '技能所属功能已关闭');
    if (candidate.source === 'bundled' && isInside(this.library.builtinDir, candidate.locator.path)) {
      const expected = await this.library.files.resolve(`${skillArea}/builtin/${candidate.name}/SKILL.md`);
      if (!(await matchesVerifiedPath(expected, path.resolve(candidate.locator.path)))) fail('SKILL_SHADOWED', '内置技能路径不匹配');
      if (!(await this.isValidBuiltinCandidate(candidate, options?.signal))) fail('SKILL_SHADOWED', '内置技能路径不匹配');
      const result = await this.builtinProvider.get({ ...candidate, source: 'custom' }, options);
      if (!this.allowed(candidate)) fail('FEATURE_DISABLED', '技能所属功能已关闭');
      return result ? { ...result, source: 'bundled' } : undefined;
    }
    if (candidate.source !== 'bundled') {
      const expected = await this.library.files.resolve(this.library.location(candidate.name, 'active'));
      if (!(await matchesVerifiedPath(expected, path.resolve(candidate.locator.path)))) fail('SKILL_SHADOWED', '个人技能路径不匹配');
      if (await containsSymlink(path.dirname(expected), options?.signal, this.library.vault.limits.maxFiles)) fail('SYMLINK', '技能目录含链接');
      await this.library.read(candidate.name);
    }
    const result = await super.get(candidate, options);
    if (!this.allowed(candidate)) fail('FEATURE_DISABLED', '技能所属功能已关闭');
    return result;
  }

  async dispose() {
    this.closed = true; this.stop(); this.prune();
    await Promise.allSettled([...this.retiring]);
    await this.builtinProvider.dispose();
    await super.dispose();
    if (this.cleanupError) throw this.cleanupError;
  }
}

export function apply(ctx) {
  let provider;
  let invalidate;
  ctx.skills.registerProvider(control => {
    invalidate = control.invalidate;
    provider = new WhalewingSkillProvider(ctx, control, ctx.whalewing.skills, () => ctx.whalewing.features());
    return provider;
  });
  ctx.on('whalewing/changed', () => invalidate?.());
  ctx.effect(() => () => provider?.dispose(), 'whalewing skill watcher');

}
