/** Draws the page again with what an act of a part found out. The data that the part has read stays beside it. */
export const note = (api, id, patch) => api.draw({ data: { ...api.state.data, [id]: { ...api.state.data?.[id], ...patch } } });
