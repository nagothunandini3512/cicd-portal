"""Merge AI Copilot and SonarQube migrations

Revision ID: a2f4b16ac39b
Revises: 0003_ai_copilot, 0003_sonarqube_analysis_enhancements
Create Date: 2026-12-03 16:04:37.035165
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = 'a2f4b16ac39b'
down_revision: Union[str, None] = ('0003_ai_copilot', '0003_sonarqube_analysis_enhancements')
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
