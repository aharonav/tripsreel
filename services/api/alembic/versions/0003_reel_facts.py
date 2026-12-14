"""what each reel ACTUALLY is after its latest edit — when it was cut, how long, to which song

Revision ID: 0003_reel_facts
Revises: 0002_events
"""
from alembic import op
import sqlalchemy as sa

revision = "0003_reel_facts"
down_revision = "0002_events"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("jobs", sa.Column("edited_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("jobs", sa.Column("duration_sec", sa.Float(), nullable=True))
    op.add_column("jobs", sa.Column("music_title", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("jobs", "music_title")
    op.drop_column("jobs", "duration_sec")
    op.drop_column("jobs", "edited_at")
