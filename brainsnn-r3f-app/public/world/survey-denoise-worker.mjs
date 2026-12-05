import {denoiseSurveyCloud} from './survey-denoise.mjs';

self.onmessage = async ({data: {cloud, options}}) => {
  try {
    const result = await denoiseSurveyCloud(cloud, {...options,
      onProgress: progress => self.postMessage({progress}),
    });
    self.postMessage({result});
  } catch (error) {
    self.postMessage({error: error.message || 'Local denoising failed.'});
  }
};
