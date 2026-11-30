import { initSettings } from './src/settings.js';
import { installFontFaceTracker } from './src/fonts.js';
import { mountExtensionSettingsPanel, updateWandVisibility } from './src/ui.js';

jQuery(async () => {
    initSettings();
    installFontFaceTracker();
    mountExtensionSettingsPanel();
    updateWandVisibility();
});
