import { createApp } from 'vue';
import { createPinia } from 'pinia';
import PetApp from './PetApp.vue';
import { useAppStore } from '../shared/store';
import { connectModelLibrary } from '../asset-packs/model-outfit-portraits';

const pinia = createPinia();
const store = useAppStore(pinia);
store.connect(window.petDesktop?.role === 'pet' ? window.petDesktop : undefined);
const stopModels = connectModelLibrary(window.petDesktop);
createApp(PetApp).use(pinia).mount('#app');
window.addEventListener('pagehide', () => { stopModels?.(); store.disconnect(); }, { once: true });
