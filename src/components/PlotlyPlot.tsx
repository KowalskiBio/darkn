import Plotly from "plotly.js";
import createPlotlyComponent from "react-plotly.js/factory";

/** Isolated so the (large) Plotly bundle is only loaded on demand. */
const Plot = createPlotlyComponent(Plotly);

export default Plot;