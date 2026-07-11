const fs = require('fs');
const path = require('path');

const backendUrl = process.env.BACKEND_URL || "https://chatbot-enhanced.onrender.com";
const configContent = `// Auto-generated during build. Do not edit manually.
const CONFIG = {
  API_BASE_URL: "${backendUrl}"
};
`;

fs.writeFileSync(path.join(__dirname, 'js', 'config.js'), configContent);
console.log(`[Build] Generated js/config.js with API_BASE_URL: ${backendUrl}`);
