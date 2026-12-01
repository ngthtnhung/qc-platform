"""task param numbered + test case belongs to a flow script

Revision ID: 0013
Revises: 0012
"""
from alembic import op
import sqlalchemy as sa

revision = '0013'
down_revision = '0012'
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table('automation_task_params', schema=None) as batch_op:
        batch_op.add_column(sa.Column('numbered', sa.Boolean(), nullable=False, server_default=sa.false()))
    op.execute("UPDATE automation_task_params SET numbered = true WHERE type = 'multiline'")
    with op.batch_alter_table('automation_tasks', schema=None) as batch_op:
        batch_op.add_column(sa.Column('flow_task_id', sa.Uuid(), nullable=True))
        batch_op.create_index(batch_op.f('ix_automation_tasks_flow_task_id'), ['flow_task_id'], unique=False)
        batch_op.create_foreign_key(batch_op.f('fk_automation_tasks_flow_task_id_automation_tasks'), 'automation_tasks', ['flow_task_id'], ['id'], ondelete='SET NULL')


def downgrade() -> None:
    with op.batch_alter_table('automation_tasks', schema=None) as batch_op:
        batch_op.drop_constraint(batch_op.f('fk_automation_tasks_flow_task_id_automation_tasks'), type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_automation_tasks_flow_task_id'))
        batch_op.drop_column('flow_task_id')
    with op.batch_alter_table('automation_task_params', schema=None) as batch_op:
        batch_op.drop_column('numbered')
