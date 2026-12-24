import {
  removePiUserModel,
  resolveConductorSetupRoots,
  resolvePiModelDetails,
  selectPiUserModel,
  syncPiModelsStore,
} from '@agents-ensemble/core';
import { resolveConductorCommandContext, type ConductorCommandOptions } from './conductor-auth-command.js';

async function userPiOptions(options: ConductorCommandOptions) {
  const context = await resolveConductorCommandContext(options);
  if (context.auth.backend !== 'pi' || !context.auth.pi) throw new Error('Models commands require the Pi conductor backend.');
  const projectDir = context.auth.pi.pi?.projectDir;
  const { roots } = await resolveConductorSetupRoots({ repoRoot: context.repoRoot, readonlyProjectPiDir: projectDir });
  return { ...context.auth.pi, pi: { ...context.auth.pi.pi, agentDir: roots.agentDir, projectDir: projectDir ?? roots.projectDir } };
}

export async function runPiModelsSelect(options: ConductorCommandOptions, qualified: string) {
  const slash = qualified.indexOf('/');
  const provider = qualified.slice(0, slash);
  const modelId = qualified.slice(slash + 1);
  if (slash <= 0 || !modelId.trim() || /\s/.test(provider)) throw new Error('Specify a model as <provider>/<model>.');
  const pi = await userPiOptions(options);
  await resolvePiModelDetails({ ...pi, modelId: qualified });
  return selectPiUserModel({ ...pi, provider, modelId });
}

export async function runPiModelsRemove(options: ConductorCommandOptions, modelId: string) {
  const provider = options.provider?.trim();
  if (!provider) throw new Error('Pass --provider <id>.');
  return removePiUserModel({ ...(await userPiOptions(options)), provider, modelId });
}

export async function runPiModelsStoreSync(options: ConductorCommandOptions) {
  return syncPiModelsStore({ ...(await userPiOptions(options)), ...(options.provider ? { provider: options.provider } : {}) });
}
