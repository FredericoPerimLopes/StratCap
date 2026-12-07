const path = require('path');

module.exports = {
  plugins: {
    // Explicit path: Tailwind otherwise looks for its config in the current working directory.
    tailwindcss: { config: path.join(__dirname, 'tailwind.config.js') },
    autoprefixer: {},
  },
};
