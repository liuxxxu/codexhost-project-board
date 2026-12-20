const GLYPHS = {
  "check-outline": {
    box: "0 0 16 16",
    body: '<path d="M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4" stroke="currentColor"></path>',
  },
  "queue-outline": {
    box: "0 0 16 16",
    body: '<path d="M5 6.75H11" stroke="currentColor"></path><path d="M5 9H8" stroke="currentColor"></path><path d="M2.37067 11.2497C1.5872 9.89252 1.32042 8.29798 1.61945 6.7597C1.91847 5.22141 2.76317 3.84293 3.99801 2.87809C5.23285 1.91325 6.7747 1.427 8.33964 1.50888C9.90458 1.59076 11.3873 2.23526 12.5147 3.32369C13.6422 4.41232 14.3384 5.8717 14.4751 7.43304C14.6118 8.99438 14.1797 10.5525 13.2585 11.8205C12.3372 13.0885 10.9889 13.9809 9.4617 14.3334C8.18666 14.6277 6.8587 14.529 5.64964 14.0601C5.17095 13.8745 4.76937 13.4929 4.26509 13.3963C3.67389 13.2832 2.95232 13.5595 2.0377 14.3334" stroke="currentColor"></path>',
  },
  "pin-outline": {
    box: "0 0 16 16",
    body: '<path d="M9.96976 1.70572L13.1554 3.93629L10.9019 8.12317L11.5158 11.605L10.7192 12.7427L2.52767 7.00693L3.3243 5.86922L6.80612 5.25528L9.96976 1.70572Z" stroke="currentColor" stroke-linejoin="round"></path><path d="M6.05285 9.47511C6.27284 9.16094 6.70586 9.08458 7.02003 9.30457C7.3342 9.52455 7.41055 9.95757 7.19057 10.2717L3.98587 14.4708L3.21223 13.9291L6.05285 9.47511Z" fill="currentColor"></path>',
  },
  "pin-fill": {
    box: "0 0 16 16",
    body: '<path d="M9.96976 1.70572L13.1554 3.93629L10.9019 8.12317L11.5158 11.605L10.7192 12.7427L2.52767 7.00693L3.3243 5.86922L6.80612 5.25528L9.96976 1.70572Z" fill="currentColor" stroke="currentColor" stroke-linejoin="round"></path><path d="M6.05285 9.47511C6.27284 9.16094 6.70586 9.08458 7.02003 9.30457C7.3342 9.52455 7.41055 9.95757 7.19057 10.2717L3.98587 14.4708L3.21223 13.9291L6.05285 9.47511Z" fill="currentColor"></path>',
  },
  "archive-outline": {
    box: "0 0 16 16",
    body: '<path d="M13.5 2.5H2.5C1.94772 2.5 1.5 2.94772 1.5 3.5V4.5C1.5 5.05228 1.94772 5.5 2.5 5.5H13.5C14.0523 5.5 14.5 5.05228 14.5 4.5V3.5C14.5 2.94772 14.0523 2.5 13.5 2.5Z" stroke="currentColor"></path><path d="M2.5 5.5V13.5C2.5 13.7652 2.60536 14.0196 2.79289 14.2071C2.98043 14.3946 3.23478 14.5 3.5 14.5H12.5C12.7652 14.5 13.0196 14.3946 13.2071 14.2071C13.3946 14.0196 13.5 13.7652 13.5 13.5V5.5" stroke="currentColor"></path><path d="M6.5 9.5H9.5" stroke="currentColor"></path>',
  },
  "edit-outline": {
    box: "0 0 16 16",
    body: '<path d="M9.9 2.9L13.1 6.1L6.2 13L2.6 13.4L3 9.8L9.9 2.9Z" stroke="currentColor" stroke-linejoin="round"></path><path d="M8.4 4.4L11.6 7.6" stroke="currentColor"></path>',
  },
  "trash-outline": {
    box: "0 0 16 16",
    body: '<path d="M3.2 4.4H12.8" stroke="currentColor"></path><path d="M6.1 4.4V3.2C6.1 2.8 6.4 2.5 6.8 2.5H9.2C9.6 2.5 9.9 2.8 9.9 3.2V4.4" stroke="currentColor"></path><path d="M4.4 4.4L4.8 12.9C4.8 13.5 5.3 14 5.9 14H10.1C10.7 14 11.2 13.5 11.2 12.9L11.6 4.4" stroke="currentColor"></path><path d="M6.6 6.7V11.6M9.4 6.7V11.6" stroke="currentColor" stroke-linecap="round"></path>',
  },
  "unarchive-outline": {
    box: "0 0 20 20",
    body: '<path fill-rule="evenodd" clip-rule="evenodd" d="M15.8659 2.05975C17.2603 2.05995 18.3913 3.19096 18.3914 4.58527V5.4874C18.3914 6.02747 18.2192 6.52672 17.9303 6.93735C17.9336 6.96524 17.9388 6.99318 17.9388 7.02195V12.8884C17.9388 13.6345 17.9395 14.2379 17.8996 14.7254C17.8642 15.1593 17.7936 15.5499 17.6373 15.9141L17.5654 16.0685C17.278 16.6328 16.8405 17.1046 16.3038 17.434L16.0679 17.5661C15.66 17.7739 15.2196 17.8598 14.7237 17.9003C14.2362 17.9401 13.6327 17.9405 12.8867 17.9405H7.11122C6.36511 17.9405 5.76171 17.9401 5.27418 17.9003C4.84051 17.8649 4.44949 17.7952 4.08545 17.6391L3.93104 17.5661C3.36673 17.2785 2.89392 16.8414 2.56465 16.3044L2.43245 16.0685C2.22473 15.6608 2.13878 15.2211 2.09825 14.7254C2.05841 14.2379 2.05912 13.6345 2.05912 12.8884V7.02195C2.05912 6.99284 2.06422 6.96449 2.06758 6.93629C1.77931 6.52592 1.60858 6.02687 1.60858 5.4874V4.58527C1.60876 3.19084 2.73962 2.05975 4.1341 2.05975H15.8659ZM16.4984 7.92936C16.296 7.98169 16.0847 8.01288 15.8659 8.01291H4.1341C3.91478 8.01291 3.70246 7.98194 3.49955 7.92936V12.8884C3.49955 13.6582 3.50053 14.1927 3.53445 14.608C3.56769 15.0146 3.62923 15.244 3.71635 15.415L3.7925 15.5514C3.98339 15.8627 4.25749 16.1165 4.58464 16.2833L4.72529 16.3435C4.88095 16.3993 5.08638 16.4402 5.39158 16.4651C5.80685 16.4991 6.34138 16.5001 7.11122 16.5001H12.8867C13.6564 16.5001 14.1911 16.499 14.6063 16.4651C15.0128 16.432 15.2423 16.3703 15.4133 16.2833L15.5508 16.2061C15.8618 16.0152 16.116 15.7419 16.2827 15.415L16.3429 15.2732C16.3985 15.1177 16.4396 14.9128 16.4645 14.608C16.4985 14.1927 16.4984 13.6583 16.4984 12.8884V7.92936ZM4.1341 3.50019C3.53511 3.50019 3.0492 3.98631 3.04902 4.58527V5.4874C3.04902 6.08649 3.535 6.57248 4.1341 6.57248H15.8659C16.4648 6.57228 16.951 6.08638 16.951 5.4874V4.58527C16.9509 3.98644 16.4647 3.50038 15.8659 3.50019H4.1341Z" fill="currentColor"></path><path d="M10 14.1V10.1M7.85 12.05L10 9.9L12.15 12.05" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"></path>',
  },
  "archive-off-outline": {
    box: "0 0 16 16",
    body: '<g><rect x="1.9" y="2.1" width="12.2" height="3.4" rx="1.1"></rect><path d="M2.95 5.7v4.8a2.9 2.9 0 0 0 2.9 2.9h4.3a2.9 2.9 0 0 0 2.9-2.9V5.7"></path></g><path d="m2.2 1.3 11.6 12.8"></path>',
  },
  "archive-check-outline": {
    box: "0 0 16 16",
    body: '<rect x="1.9" y="2.1" width="12.2" height="3.4" rx="1.1"></rect><path d="M2.95 5.7v4.8a2.9 2.9 0 0 0 2.9 2.9h4.3a2.9 2.9 0 0 0 2.9-2.9V5.7"></path><path d="m6 9.35 1.4 1.4 2.6-2.6"></path>',
  },
  "folder-close": {
    box: "0 0 16 16",
    body: '<path d="M1.50439 3.11059C1.50439 2.55831 1.95211 2.1106 2.50439 2.1106H5.43389C5.67773 2.1106 5.91318 2.19969 6.09593 2.36113L7.71649 3.79265C7.89924 3.95409 8.1347 4.04319 8.3785 4.04319H13.4958C14.0481 4.04319 14.4958 4.4909 14.4958 5.04319V12.8894C14.4958 13.4417 14.0481 13.8894 13.4958 13.8894H2.50439C1.95211 13.8894 1.50439 13.4417 1.50439 12.8894V4.04319V3.11059Z" stroke="currentColor"></path><path d="M3.63501 7.66614H12.3647" stroke="currentColor"></path>',
  },
  "workspace-tree-outline": {
    box: "0 0 16 16",
    body: '<path d="M14 12.05c0 .8-.65 1.45-1.46 1.45H3.46C2.65 13.5 2 12.85 2 12.05v-8.1c0-.8.65-1.45 1.46-1.45h2.4c.49 0 .94.24 1.21.65l.5.73c.27.4.73.65 1.21.65h3.76c.8 0 1.46.65 1.46 1.45v6.02Z"></path><path d="M8.7 8.1v3M11.2 8.1v3"></path>',
  },
  "new-chat-outline": {
    box: "0 0 16 16",
    body: '<path d="M2.37091 11.2501C1.58745 9.89288 1.32067 8.29835 1.61969 6.76006C1.91872 5.22177 2.76342 3.8433 3.99826 2.87846C5.2331 1.91362 6.77494 1.42737 8.33988 1.50925C9.90482 1.59113 11.3875 2.23562 12.5149 3.32406C13.6425 4.41269 14.3387 5.87206 14.4754 7.4334C14.612 8.99474 14.18 10.5529 13.2587 11.8209C12.3375 13.0888 10.9891 13.9813 9.46194 14.3337C8.18691 14.628 6.85895 14.5294 5.64989 14.0605C5.1712 13.8748 4.76962 13.4932 4.26534 13.3967C3.67413 13.2835 2.95257 13.5598 2.03794 14.3337" stroke="currentColor"></path><path d="M8 5V11" stroke="currentColor"></path><path d="M5 8H11" stroke="currentColor"></path>',
  },
  "activity-filter-outline": {
    box: "0 0 16 16",
    body: '<path d="M2.5 4.5h11"></path><path d="M4.5 8h7"></path><path d="M6.5 11.5h3"></path>',
  },
  "check-double-outline": {
    box: "0 0 16 16",
    body: '<path d="M2.1 8.3 5 11.2 10.4 5.2" stroke-linecap="round" stroke-linejoin="round"></path><path d="M6.8 8.3 9.7 11.2 14 6.4" stroke-linecap="round" stroke-linejoin="round"></path>',
  },
  "flat-list-outline": {
    box: "0 0 16 16",
    body: '<path d="M6 3.5h7.5M6 8h7.5M6 12.5h7.5"></path><path d="M2.6 3.5h.01M2.6 8h.01M2.6 12.5h.01"></path>',
  },
  "clock-outline": {
    box: "0 0 16 16",
    body: '<path d="M8 14C11.3137 14 14 11.3137 14 8C14 4.68629 11.3137 2 8 2C4.68629 2 2 4.68629 2 8C2 11.3137 4.68629 14 8 14Z" stroke="currentColor"></path><path d="M8 4.31V8.46L11 10.08" stroke="currentColor"></path>',
  },
  "eye-outline": {
    box: "0 0 16 16",
    body: '<path d="M1.5 8C3.36 4.41 5.52 2.63 8 2.63C10.48 2.63 12.64 4.41 14.5 8C12.64 11.59 10.48 13.37 8 13.37C5.52 13.37 3.36 11.59 1.5 8Z" stroke="currentColor"></path><circle cx="8" cy="8" r="2.25" stroke="currentColor"></circle>',
  },
  "group-outline": {
    box: "0 0 16 16",
    body: '<circle cx="5.1" cy="5.4" r="2.1" stroke="currentColor"></circle><path d="M1.7 13c0-1.9 1.5-3.2 3.4-3.2S8.5 11.1 8.5 13" stroke="currentColor"></path><circle cx="11.5" cy="5.9" r="1.7" stroke="currentColor"></circle><path d="M9.4 12.8c.2-1.6 1.2-2.6 2.4-2.6 1.3 0 2.4 1.1 2.4 2.6" stroke="currentColor"></path>',
  },
  "question-outline": {
    box: "0 0 16 16",
    body: '<path d="M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z" stroke="currentColor"></path><path d="M5.75 6.69646C5.75 6.29865 5.88196 5.90976 6.12919 5.57899C6.37643 5.24821 6.72783 4.99041 7.13896 4.83817C7.5501 4.68593 8.0025 4.6461 8.43895 4.72371C8.87541 4.80132 9.27632 4.99289 9.59099 5.27419C9.90566 5.55549 10.12 5.91388 10.2068 6.30406C10.2936 6.69423 10.249 7.09866 10.0787 7.4662C9.90843 7.83373 9.62004 8.14787 9.25003 8.36889C9.19476 8.4019 9.13803 8.43262 9.08004 8.46099C8.52566 8.73217 8 9.20817 8 9.82532" stroke="currentColor"></path><path d="M8 10.7416V11.7416" stroke="currentColor"></path>',
  },
  gear: {
    box: "0 0 24 24",
    body: '<circle cx="12" cy="12" r="3.2" stroke="currentColor"></circle><path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" stroke="currentColor"></path>',
  },
};

const SVG_NS = "http://www.w3.org/2000/svg";

export function officialIcon(name, size) {
  const glyph = GLYPHS[name];
  if (!glyph) {
    return null;
  }
  const node = document.createElementNS(SVG_NS, "svg");
  node.setAttribute("width", String(size || 16));
  node.setAttribute("height", String(size || 16));
  node.setAttribute("viewBox", glyph.box);
  node.setAttribute("fill", "none");
  node.setAttribute("stroke", "currentColor");
  node.setAttribute("stroke-width", "1.3");
  node.setAttribute("aria-hidden", "true");
  node.innerHTML = glyph.body;
  return node;
}

export function gripIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "9");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "3.5 2 9 12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  for (const y of [4, 8, 12]) {
    for (const x of [5.5, 10.5]) {
      const dot = document.createElementNS(SVG_NS, "circle");
      dot.setAttribute("cx", String(x));
      dot.setAttribute("cy", String(y));
      dot.setAttribute("r", "1.15");
      dot.setAttribute("fill", "currentColor");
      svg.append(dot);
    }
  }
  return svg;
}

export function moreIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  for (const cx of [3.6, 8, 12.4]) {
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", String(cx));
    dot.setAttribute("cy", "8");
    dot.setAttribute("r", "1.15");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
  }
  return svg;
}

export function slidersIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.innerHTML =
    '<path d="M2.3 5h5.85M12.05 5h1.65" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"></path><circle cx="9.95" cy="5" r="1.45" stroke="currentColor" stroke-width="1.3"></circle><path d="M2.3 11h1.65M7.85 11h5.85" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"></path><circle cx="5.75" cy="11" r="1.45" stroke="currentColor" stroke-width="1.3"></circle>';
  return svg;
}

export function searchIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "16");
  svg.setAttribute("height", "16");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.innerHTML =
    '<circle cx="7" cy="7" r="4.3" stroke="currentColor" stroke-width="1.3"></circle><path d="M10.2 10.2 13.4 13.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"></path>';
  return svg;
}

export function checkIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.innerHTML =
    '<path d="M3.4 8.4 6.4 11.4 12.8 4.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"></path>';
  return svg;
}

export function eyeOffIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.innerHTML =
    '<path d="M6.2 3.4C7 3.1 7.6 3 8 3c3 0 5.4 2.4 6 5-.2.9-.6 1.7-1.2 2.4M9.9 12.5c-.6.3-1.3.5-1.9.5-3 0-5.4-2.4-6-5 .2-.9.6-1.7 1.2-2.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"></path><circle cx="8" cy="8" r="2.1" stroke="currentColor" stroke-width="1.2"></circle><path d="M2.8 2.8l10.4 10.4" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"></path>';
  return svg;
}
