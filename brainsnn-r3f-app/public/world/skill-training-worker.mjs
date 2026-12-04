import { runSkillTraining } from './skill-training-data.mjs';

self.addEventListener('message', async ({ data }) => {
  try {
    const report = await runSkillTraining(data.settings, {
      onProgress: progress => self.postMessage({ type: 'progress', progress }),
    });
    self.postMessage({ type: 'result', report });
  } catch (error) {
    self.postMessage({ type: 'error', error: error.message });
  }
}, { once: true });
