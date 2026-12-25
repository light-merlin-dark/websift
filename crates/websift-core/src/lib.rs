//! Offline extraction from HTML or externally scored blocks.
#![forbid(unsafe_code)]

mod authors;
mod title_rank;
mod rankers;
mod dates;
mod json;
mod engine;
mod frontmatter;
pub use engine::{body_matrix, extract_with_weights, FullExtractResult};
pub use frontmatter::with_frontmatter;

pub mod html;
pub mod prune;
pub mod selection;
pub mod weights;

pub use weights::WeightsBundle;
use html::Block;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ExtractMode {
    #[default]
    Article,
    MainContent,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum OutputFormat {
    #[default]
    Text,
    Markdown,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct ExtractOptions {
    pub mode: ExtractMode,
    pub format: OutputFormat,
    pub frontmatter: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExtractResult {
    pub indices: Vec<usize>,
    pub body: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    InvalidCheckpoint,
    InvalidInput,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidCheckpoint => "invalid tiny checkpoint",
            Self::InvalidInput => "invalid feature or score vector",
        })
    }
}
impl std::error::Error for Error {}

/// Prune before tokenization, as in the JS engine. Scores must correspond
/// to the returned block order, not the original DOM order.
pub fn prepare(html: &str) -> Vec<Block> {
    html::extract_blocks(&html::parse_html(&prune::trim_page(html)))
}

/// Select and render already scored blocks without any implicit model fallback.
pub fn extract_scored(
    blocks: &[Block],
    probabilities: &[f64],
    cut: f64,
    span: Option<&[f64]>,
    options: ExtractOptions,
) -> Result<ExtractResult, Error> {
    let indices = selection::choose_blocks(blocks, probabilities, cut, span, options.mode)?;
    let body = match options.format {
        OutputFormat::Markdown => selection::render_markdown(blocks, &indices),
        OutputFormat::Text => {
            let joined = indices.iter().map(|&i| selection::body_text_of(&blocks[i]))
                .filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n");
            let s = joined.trim();
            (!s.is_empty()).then(|| s.to_owned())
        }
    };
    Ok(ExtractResult { indices, body })
}
