# Evals

Automated evaluation system for harness-kit skills. Tests skill behavior across Claude models to ensure quality and compatibility.

## Setup

### 1. Create a virtual environment

```bash
cd evals
python3 -m venv venv
source venv/bin/activate  # On Windows: venv\Scripts\activate
```

### 2. Install dependencies

```bash
pip install -r requirements.txt
```

The system requires:
- `anthropic>=0.40.0` - Anthropic API client
- `pyyaml>=6.0` - YAML task definitions
- `jinja2>=3.1.0` - Template rendering

## Usage

### Running offline tests (no API key required)

Use pre-committed golden responses to validate test structure without API calls:

```bash
python runner.py --offline
```

This mode:
- Loads responses from `evals/golden/`
- Runs structural checks only (code graders)
- No API costs
- Fast validation for CI/development

Note: the committed golden responses were generated against Claude 4-era
models. They're sample text for exercising the grading pipeline offline, not
a claim about current model output — `config.py`'s `MODELS` dict (used by
live, non-offline runs) is what tracks the actual current model lineup, and
staying in sync with that is unaffected by the golden corpus being dated.
Re-generating the golden corpus against current models is tracked as
separate follow-up work, not required for this to keep working.

### Running with API key

Set your Anthropic API key and run full evaluations:

```bash
export ANTHROPIC_API_KEY="your-key-here"
python runner.py
```

This mode:
- Calls Claude API for each trial
- Runs both structural and quality grading
- Generates comprehensive results
- Costs API tokens

### Common options

```bash
# Test a single skill
python runner.py --skill research

# Test with one model only
python runner.py --model sonnet

# Structure checks only (no quality grading = lower cost)
python runner.py --structure-only

# Include plugin-authored evals
python runner.py --include-plugin-evals

# Preview what would run
python runner.py --dry-run
```

### Combining flags

```bash
# Fast feedback during development
python runner.py --skill explain --structure-only

# Full eval for one skill before release
python runner.py --skill research --model sonnet
```

## Output

Results are written to `evals/results/latest.json` with:
- Per-trial outputs and grades
- Pass/fail metrics
- Quality scores
- Model compatibility data

To render the compatibility page:

```bash
python render_results.py
```

## CI Integration

The `.github/workflows/evals.yml` workflow runs when started by hand from the Actions tab:
- Installs Python 3.11 and dependencies
- Runs offline tests if no API key, and publishes nothing
- Runs full evals if API key available
- Opens PR with updated results, if it called a model

## Plugin evals

Some plugins also carry cases for [`claude plugin eval`](https://code.claude.com/docs/en/plugin-evals), in `plugins/<name>/evals/`. These run the skill in a real Claude Code session, so they can check that the right skill starts, that it stays out of the way when it should, and what its subagents do.

```bash
# Free: tests the graders against hand-written answers, with no model
node scripts/test-plugin-evals.mjs

# Calls the model on your account
claude plugin eval plugins/lineage --scaffold --ablation none --threshold 0.8 --no-publish --max-cost-usd 2
```

CI runs the first one. It checks that each case loads, that its files can be found, and that its graders sort hand-written good answers from bad ones. It does not show that a skill works. Each new case needs a good and a bad answer in `scripts/plugin-eval-samples.mjs`. A case that needs files keeps them in `repo/`, and its `scaffold.sh` copies them into the empty workspace of the run. `.github/workflows/plugin-evals.yml` does the paid runs, when started by hand or on a pull request with the `run-evals` label.

## Directory structure

```
evals/
├── README.md              ← this file
├── requirements.txt       ← Python dependencies
├── config.py              ← model names, paths, settings
├── runner.py              ← main eval runner
├── grader.py              ← code and quality grading logic
├── results.py             ← metrics and result serialization
├── render_results.py      ← generate compatibility.md
├── tasks/                 ← eval task definitions (YAML)
├── fixtures/              ← test fixtures (file trees)
├── golden/                ← pre-committed responses for offline mode
└── results/               ← output JSON files
```
