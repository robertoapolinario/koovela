import { tokens } from '@koovela/design-tokens';

// Gerado de assets/auth/*.svg (baixados do Figma uHnkbY8CjhyvGU31WrpKN0, C01 5:2, C02 5:41 e C09 6:456 e C18 8:640). O React Native
// desenha SVG pelo react-native-svg (SvgXml), que recebe o XML como texto. As cores do desenho vêm dos tokens
// (SC-010: trocar a cor de marca muda o app sem editar este arquivo); o resto do XML é o do Figma.
const c = tokens.color;

export const elo = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="390" height="330" viewBox="0 0 390 330" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="elo (ilustra&#195;&#167;&#195;&#163;o)">
<path id="Vector" opacity="0.95" d="M255 170C255 227.99 207.99 275 150 275C92.0101 275 45 227.99 45 170C45 112.01 92.0101 65 150 65C207.99 65 255 112.01 255 170Z" stroke-width="30" stroke="${c.brand.creme.DEFAULT}"/>
<path id="Vector_2" d="M367 170C367 227.99 319.99 275 262 275C204.01 275 157 227.99 157 170C157 112.01 204.01 65 262 65C319.99 65 367 112.01 367 170Z" stroke-width="30" stroke="${c.brand.terracota.DEFAULT}"/>
</g>
</svg>
`;
export const qr = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="&#195;&#173;cone/qr">
<path id="Vector" d="M2.5 2.5H8.33333V8.33333H2.5V2.5Z" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.brand.creme.DEFAULT}"/>
<path id="Vector_2" d="M11.6667 2.5H17.5V8.33333H11.6667V2.5Z" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.brand.creme.DEFAULT}"/>
<path id="Vector_3" d="M2.5 11.6667H8.33333V17.5H2.5V11.6667Z" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.brand.creme.DEFAULT}"/>
<path id="Vector_4" d="M16.6667 11.6667V17.5M11.6667 16.6667H14.1667M11.6667 11.6667H14.1667V14.1667H11.6667V11.6667Z" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.brand.creme.DEFAULT}"/>
</g>
</svg>
`;
export const arrowLeft = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="&#195;&#173;cone/arrow-left">
<path id="Vector" d="M15.8333 10H4.16667M10 4.16667L4.16667 10L10 15.8333" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.neutral['900']}"/>
</g>
</svg>
`;
export const lock = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="&#195;&#173;cone/lock">
<path id="Vector" d="M3.75 8.25H14.25C15.0784 8.25 15.75 8.92157 15.75 9.75V15C15.75 15.8284 15.0784 16.5 14.25 16.5H3.75C2.92157 16.5 2.25 15.8284 2.25 15V9.75C2.25 8.92157 2.92157 8.25 3.75 8.25Z" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" stroke="${c.feedback.info.DEFAULT}"/>
<path id="Vector_2" d="M5.25 8.25V5.25C5.25 4.25544 5.64509 3.30161 6.34835 2.59835C7.05161 1.89509 8.00544 1.5 9 1.5C9.99456 1.5 10.9484 1.89509 11.6517 2.59835C12.3549 3.30161 12.75 4.25544 12.75 5.25V8.25" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" stroke="${c.feedback.info.DEFAULT}"/>
</g>
</svg>
`;
export const user = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="&#195;&#173;cone/user">
<path id="Vector" d="M13.3333 6.66667C13.3333 8.50762 11.8409 10 10 10C8.15905 10 6.66667 8.50762 6.66667 6.66667C6.66667 4.82572 8.15905 3.33333 10 3.33333C11.8409 3.33333 13.3333 4.82572 13.3333 6.66667Z" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.text.secondary}"/>
<path id="Vector_2" d="M3.33333 17.5C3.33333 14.1667 6.66667 12.5 10 12.5C13.3333 12.5 16.6667 14.1667 16.6667 17.5" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.text.secondary}"/>
</g>
</svg>
`;
export const chevronRight = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="&#195;&#173;cone/chevron-right">
<path id="Vector" d="M6.75 13.5L11.25 9L6.75 4.5" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" stroke="${c.neutral['300']}"/>
</g>
</svg>
`;
export const xIcon = `<svg preserveAspectRatio="none" overflow="visible" style="display: block;" width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
<g id="&#195;&#173;cone/x">
<path id="Vector" d="M15 5L5 15M5 5L15 15" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" stroke="${c.feedback.error.DEFAULT}"/>
</g>
</svg>
`;
