import type { TestProject } from 'vitest/node';
import './env';
import { startApp } from './app';

export default async function setup(project: Pick<TestProject, 'provide'>) {
  const remote = process.env.TWIGGY_URL;
  if (remote) {
    if (!['http:', 'https:'].includes(new URL(remote).protocol)) throw new Error('TWIGGY_URL must be an HTTP or HTTPS address.');
    project.provide('twiggyUrl', remote);
    return;
  }
  const app = await startApp();
  project.provide('twiggyUrl', app.url);
  return app.stop;
}
