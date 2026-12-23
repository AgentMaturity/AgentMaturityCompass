import { html } from "../html.js";

export function table(headings, rows) {
  return html`<div class="table-wrap"><table><thead><tr>${headings.map(h => html`<th scope="col">${h}</th>`)}</tr></thead>
    <tbody>${rows.map(row => html`<tr>${row.map(cell => html`<td>${cell}</td>`)}</tr>`)}</tbody></table></div>`;
}
