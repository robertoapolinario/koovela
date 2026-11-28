import { tokens } from '@koovela/design-tokens';

// Gerado de assets/auth/*.svg (baixados do Figma uHnkbY8CjhyvGU31WrpKN0, C01 5:2 e C02 5:41). O React Native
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
