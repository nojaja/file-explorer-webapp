import config from './jest.config.js';

export default {
  ...config,
  testTimeout: 120_000,
};
